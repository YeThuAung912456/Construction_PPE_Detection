package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"siteguard/internal/events"
)

//go:embed schema.sql
var schema string

const maxJPEG = 2 << 20
const cameraJSON = `jsonb_build_object('id', id, 'name', name, 'zone', zone, 'customer', zone, 'group', location_group, 'modelId', model_id,
 'unitId', COALESCE(registry_unit_id, CASE WHEN id ~ '^CCTV-[0-9]{6}$' AND media_path = 'approved_' || id THEN id END),
 'assignedTo',created_by,'sampleMs',sample_ms,'tools', COALESCE(detection_tools,(SELECT classes FROM models WHERE models.id=model_id),'{}'::text[]), 'lastSeenAt', last_seen,
 'posterUrl', NULL, 'streamUrl', CASE WHEN media_path IS NOT NULL THEN '/live/' || media_path || '/index.m3u8' END,
 'status', CASE WHEN status = 'Online' AND (last_seen IS NULL OR last_seen < now() - interval '20 seconds') THEN 'Offline' ELSE status END)`
const incidentJSON = `jsonb_build_object('id', id, 'cameraId', camera_id, 'violation', violation, 'severity', severity,
 'occurredAt', occurred_at, 'status', status, 'imageUrl', '/api/v1/incidents/' || id || '/image')`
const settingsJSON = `jsonb_build_object('siteName', site_name, 'timezone', timezone,
 'emailAlerts', email_alerts, 'offlineAlerts', offline_alerts)`

var identifier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)
var mediaPath = regexp.MustCompile(`^[A-Za-z0-9_-]{1,80}$`)
var unitIDPattern = regexp.MustCompile(`^(CCTV-[0-9]{6}|CH-[0-9a-f]{32})$`)

type app struct {
	events.UnimplementedEventIngestServer
	db              *pgxpool.Pool
	imageDir        string
	models          map[string]inferenceModel
	workerCameras   map[string]string
	dynamicCameras  sync.Map
	detectionFrames sync.Map
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	db, err := pgxpool.New(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	startup, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if _, err := db.Exec(startup, schema); err != nil {
		return fmt.Errorf("initialize schema: %w", err)
	}
	if err := bootstrapAdmin(startup, db); err != nil {
		return fmt.Errorf("platform accounts bootstrap: %w", err)
	}

	cameraID, path := env("BOOTSTRAP_CAMERA_ID", "CAM-01"), env("BOOTSTRAP_MEDIA_PATH", "site")
	if !identifier.MatchString(cameraID) || !mediaPath.MatchString(path) {
		return errors.New("invalid bootstrap camera configuration")
	}
	var modelID, modelName string
	switch env("MODEL_FORMAT", "yolox") {
	case "yolox":
		modelID, modelName = "ppe-yolox", "YOLOX PPE"
	case "yolo11":
		modelID, modelName = "ppe-yolo11", "Finalboss YOLO11m"
	default:
		return errors.New("MODEL_FORMAT must be yolox or yolo11")
	}
	tx, err := db.Begin(startup)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	if _, err := tx.Exec(startup, `INSERT INTO models (id,name,version,status,classes)
   VALUES ($1,$2,$3,'Production',ARRAY['Person','Hard hat','Safety vest'])
   ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name,version=EXCLUDED.version,
   status=EXCLUDED.status,classes=EXCLUDED.classes`, modelID, modelName, env("MODEL_VERSION", "1")); err != nil {
		return err
	}
	models := modelCatalog(env("MODEL_FORMAT", "yolox"))
	if err := addOnlineModel(models); err != nil {
		return err
	}
	for id, model := range models {
		if id == modelID {
			continue
		}
		if _, err := tx.Exec(startup, `INSERT INTO models (id,name,version,status,classes)
 VALUES ($1,$2,'1','Available',$3) ON CONFLICT (id) DO UPDATE SET classes=EXCLUDED.classes,name=EXCLUDED.name`, id, model.Name, model.Tools); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(startup, `INSERT INTO platform_model (model_id) VALUES ($1) ON CONFLICT DO NOTHING`, modelID); err != nil {
		return err
	}
	if err := tx.QueryRow(startup, `SELECT model_id FROM platform_model`).Scan(&modelID); err != nil {
		return err
	}
	if err := updateModelStatus(startup, tx, modelID); err != nil {
		return err
	}
	cameras := map[string]string{cameraID: path}
	if ids := os.Getenv("BOOTSTRAP_UNIT_IDS"); ids != "" {
		cameras = make(map[string]string)
		for _, id := range strings.Split(ids, ",") {
			if !unitIDPattern.MatchString(id) || cameras[id] != "" || len(cameras) == 16 {
				return errors.New("BOOTSTRAP_UNIT_IDS must contain up to 16 distinct legacy Unit IDs or Registry stream IDs")
			}
			cameras[id] = "approved_" + id
		}
	}
	if existing := os.Getenv("UNIFIED_EXISTING_CAMERA_ID"); existing != "" {
		if !identifier.MatchString(existing) || cameras[existing] != "" {
			return errors.New("UNIFIED_EXISTING_CAMERA_ID must be distinct from the ingress stream IDs")
		}
		cameras[existing] = "site"
	}
	for id, stream := range cameras {
		if _, err := tx.Exec(startup, `INSERT INTO cameras (id,name,zone,model_id,media_path)
   VALUES ($1,$1,'Unassigned',$3,$2)
   ON CONFLICT (id) DO UPDATE SET media_path=EXCLUDED.media_path,registry_managed=false
   WHERE cameras.registry_managed`, id, stream, modelID); err != nil {
			return err
		}
	}
	if err := tx.Commit(startup); err != nil {
		return err
	}
	imageDir := env("EVENT_IMAGE_DIR", "/events")
	if err := os.MkdirAll(imageDir, 0750); err != nil {
		return err
	}

	platform := &app{db: db, imageDir: imageDir, models: models, workerCameras: cameras}
	go refreshRegistryMetadata(ctx, db, cameras)
	if os.Getenv("REGISTRY_AUTO_DISCOVERY") == "true" {
		go platform.discoverRegistryCameras(ctx)
	}
	listener, err := net.Listen("tcp", ":9090")
	if err != nil {
		return err
	}
	grpcServer := grpc.NewServer(grpc.MaxRecvMsgSize(maxJPEG + 65536))
	defer grpcServer.Stop()
	events.RegisterEventIngestServer(grpcServer, platform)
	httpServer := &http.Server{Addr: ":8080", Handler: platform.routes(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 30 * time.Second, MaxHeaderBytes: 32 << 10}
	defer httpServer.Close()
	failures := make(chan error, 2)
	go func() { failures <- grpcServer.Serve(listener) }()
	go func() { failures <- httpServer.ListenAndServe() }()
	select {
	case err := <-failures:
		return err
	case <-ctx.Done():
		shutdown, finish := context.WithTimeout(context.Background(), 5*time.Second)
		defer finish()
		return httpServer.Shutdown(shutdown)
	}
}

func (a *app) routes() http.Handler {
	r := http.NewServeMux()
	r.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := a.db.Ping(r.Context()); err != nil {
			http.Error(w, "database unavailable", 503)
			return
		}
		w.WriteHeader(204)
	})
	r.HandleFunc("GET /metrics", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintln(w, "# TYPE siteguard_database_up gauge")
		if err := a.db.Ping(r.Context()); err != nil {
			fmt.Fprintln(w, "siteguard_database_up 0")
			return
		}
		fmt.Fprintln(w, "siteguard_database_up 1")
		var online int
		if err := a.db.QueryRow(r.Context(), `SELECT count(*) FROM cameras WHERE status='Online' AND last_seen >= now() - interval '20 seconds'`).Scan(&online); err == nil {
			fmt.Fprintf(w, "# TYPE siteguard_cameras_online gauge\nsiteguard_cameras_online %d\n", online)
		}
	})
	r.HandleFunc("POST /api/v1/login", a.login)
	r.HandleFunc("GET /api/v1/session", a.signedIn(a.session))
	r.HandleFunc("DELETE /api/v1/session", a.signedIn(a.logout))
	r.HandleFunc("PUT /api/v1/account/password", a.signedIn(a.changePassword))
	r.HandleFunc("PUT /api/v1/account/username", a.signedIn(a.changeUsername))
	r.HandleFunc("GET /api/v1/accounts", a.signedIn(adminOnly("list_accounts", a.listAccounts)))
	r.HandleFunc("POST /api/v1/accounts", a.signedIn(adminOnly("create_account", a.createAccount)))
	r.HandleFunc("PUT /api/v1/active-model", a.signedIn(adminOnly("select_model", a.selectModel)))
	r.HandleFunc("GET /api/v1/accounts/{username}/models", a.signedIn(a.modelGrants))
	r.HandleFunc("PUT /api/v1/accounts/{username}/models", a.signedIn(a.modelGrants))
	r.HandleFunc("PUT /api/v1/cameras/{id}/detection", a.signedIn(a.configureDetection))
	r.HandleFunc("PUT /api/v1/cameras/{id}/assignment", a.signedIn(a.assignCamera))
	r.HandleFunc("GET /internal/worker/cameras", a.workerProfiles)
	r.HandleFunc("GET /internal/worker/model", a.workerModel)
	r.HandleFunc("GET /internal/session", a.signedIn(a.authorizeMedia))
	r.HandleFunc("GET /api/v1/dashboard", a.signedIn(a.dashboard))
	r.HandleFunc("GET /api/v1/cameras/{id}/detections", a.signedIn(a.detectionFrame))
	r.HandleFunc("POST /api/v1/cameras", a.signedIn(a.createCamera))
	r.HandleFunc("POST /api/v1/devices", a.signedIn(a.provisionDevice))
	r.HandleFunc("POST /api/v1/cameras/{id}/publisher-credential", a.signedIn(a.rotateDeviceCredential))
	r.HandleFunc("PATCH /api/v1/cameras/{id}", a.signedIn(a.patchCamera))
	r.HandleFunc("PATCH /api/v1/incidents/{id}", a.signedIn(a.patchIncident))
	r.HandleFunc("GET /api/v1/incidents/{id}/image", a.signedIn(a.image))
	r.HandleFunc("PUT /api/v1/settings", a.signedIn(a.updateSettings))
	return r
}

func queryJSON(w http.ResponseWriter, row pgx.Row) {
	var body []byte
	err := row.Scan(&body)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, "record not found", 404)
		return
	}
	if err != nil {
		var pgError *pgconn.PgError
		if errors.As(err, &pgError) && pgError.Code == "23503" {
			http.Error(w, "referenced record does not exist", 400)
			return
		}
		log.Printf("database request failed: %v", err)
		http.Error(w, "database request failed", 500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(body)
}

func (a *app) dashboard(w http.ResponseWriter, r *http.Request) {
	user := currentAccount(r)
	queryJSON(w, a.db.QueryRow(r.Context(), `
 WITH prefs AS (SELECT * FROM settings WHERE singleton LIMIT 1),
 visible_cameras AS (SELECT * FROM cameras WHERE camera_visible(created_by,$1,$2)),
 visible_incidents AS (SELECT i.* FROM incidents i JOIN visible_cameras c ON c.id=i.camera_id),
 samples AS (
  SELECT (observed_at AT TIME ZONE timezone)::date AS day, sum(workers) AS workers, sum(compliant) AS compliant
  FROM frame_samples f JOIN visible_cameras c ON c.id=f.camera_id CROSS JOIN prefs
  WHERE observed_at >= now() - interval '31 days' GROUP BY day
 ), totals AS (
  SELECT (occurred_at AT TIME ZONE timezone)::date AS day, count(*) AS violations
  FROM visible_incidents CROSS JOIN prefs WHERE occurred_at >= now() - interval '31 days' GROUP BY day
 ), daily AS (
  SELECT calendar.day, jsonb_build_object('date',calendar.day,'workers',COALESCE(workers,0),'violations',COALESCE(violations,0),
   'compliance',round(100.0 * compliant / nullif(workers,0),1)) AS value
  FROM prefs CROSS JOIN LATERAL (
   SELECT (now() AT TIME ZONE timezone)::date - n AS day FROM generate_series(0,29) AS days(n)
  ) calendar LEFT JOIN samples ON samples.day=calendar.day LEFT JOIN totals ON totals.day=calendar.day
 )
 SELECT jsonb_build_object(
  'observedAt', now(), 'settings', (SELECT `+settingsJSON+` FROM prefs), 'deviceProtocols', $4::text[],
  'cameras', (SELECT COALESCE(jsonb_agg(`+cameraJSON+` ORDER BY id),'[]') FROM visible_cameras),
  'incidents', (SELECT COALESCE(jsonb_agg(`+incidentJSON+` ORDER BY occurred_at DESC),'[]')
    FROM (SELECT * FROM visible_incidents ORDER BY occurred_at DESC LIMIT 500) i),
  'models', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',name,'version',version,'status',status,
   'classes',classes,'precision',precision) ORDER BY id),'[]') FROM models WHERE id=ANY($3) AND model_allowed($1,id)),
  'history', (SELECT COALESCE(jsonb_agg(value ORDER BY day),'[]') FROM daily))`, user.Username, user.Role, a.modelIDs(), deviceProtocols()))
}

func decode(w http.ResponseWriter, r *http.Request, target any) bool {
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentType != "application/json" {
		http.Error(w, "application/json required", 415)
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil || decoder.Decode(new(any)) != io.EOF {
		http.Error(w, "invalid JSON body", 400)
		return false
	}
	return true
}

func valid(value string, max int) bool {
	return value != "" && len(value) <= max && !strings.ContainsRune(value, 0)
}

func (a *app) createCamera(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name, Customer, Zone, Group string
		ModelID                     json.RawMessage
	}
	if !decode(w, r, &body) {
		return
	}
	var model *string
	if !readCameraModel(w, r, body.ModelID, &model) {
		return
	}
	name, customer, group := strings.TrimSpace(body.Name), strings.TrimSpace(body.Customer), strings.TrimSpace(body.Group)
	if customer == "" {
		customer = strings.TrimSpace(body.Zone)
	}
	if !valid(name, 320) || !valid(customer, 320) || (group != "" && !valid(group, 320)) {
		log.Printf("camera inventory operation=create actor=%q outcome=invalid_details", currentAccount(r).Username)
		http.Error(w, "valid camera name and customer are required; group may be empty", 400)
		return
	}
	queryJSON(w, a.db.QueryRow(r.Context(), `INSERT INTO cameras (id,name,zone,model_id,created_by,configured_by,location_group)
  SELECT gen_random_uuid()::text,$1,$2,$3,$4,$4,$6 WHERE $3::text IS NULL OR (model_allowed($4,$3) AND $3=ANY($5)) RETURNING `+cameraJSON, name, customer, model, currentAccount(r).Username, a.modelIDs(), group))
}

func (a *app) patchCamera(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Status, Name, Customer, Group *string
		ModelID                       json.RawMessage
	}
	if !decode(w, r, &body) {
		return
	}
	if body.Status != nil && *body.Status != "Online" && *body.Status != "Offline" && *body.Status != "Maintenance" {
		http.Error(w, "invalid camera status", 400)
		return
	}
	var model *string
	if !readCameraModel(w, r, body.ModelID, &model) {
		return
	}
	user := currentAccount(r)
	for _, field := range []*string{body.Name, body.Customer, body.Group} {
		if field == nil {
			continue
		}
		*field = strings.TrimSpace(*field)
		if !(field == body.Group && *field == "") && !valid(*field, 320) {
			log.Printf("camera inventory operation=edit camera=%q actor=%q outcome=invalid_details", r.PathValue("id"), user.Username)
			http.Error(w, "invalid camera name, customer, or group", 400)
			return
		}
	}
	queryJSON(w, a.db.QueryRow(r.Context(), `UPDATE cameras SET status=COALESCE($2,status),
  name=COALESCE($8,name), location_group=COALESCE($10,CASE WHEN $9 IS DISTINCT FROM zone AND $9 IS NOT NULL THEN '' ELSE location_group END), zone=COALESCE($9,zone),
  configured_by=CASE WHEN $3 THEN $5 ELSE configured_by END, detection_tools=CASE WHEN $3 THEN NULL ELSE detection_tools END,
  model_id=CASE WHEN $3 THEN $4 ELSE model_id END WHERE id=$1 AND (NOT $3 OR media_path IS NULL)
  AND (NOT $3 OR $4::text IS NULL OR (model_allowed($5,$4) AND $4=ANY($7))) AND camera_visible(created_by,$5,$6) RETURNING `+cameraJSON,
		r.PathValue("id"), body.Status, body.ModelID != nil, model, user.Username, user.Role, a.modelIDs(), body.Name, body.Customer, body.Group))
}

func (a *app) patchIncident(w http.ResponseWriter, r *http.Request) {
	var body struct{ Status string }
	if !decode(w, r, &body) {
		return
	}
	if body.Status != "Open" && body.Status != "Resolved" {
		http.Error(w, "invalid incident status", 400)
		return
	}
	user := currentAccount(r)
	queryJSON(w, a.db.QueryRow(r.Context(), `UPDATE incidents SET status=$2 WHERE id=$1
  AND camera_id IN (SELECT id FROM cameras WHERE camera_visible(created_by,$3,$4)) RETURNING `+incidentJSON,
		r.PathValue("id"), body.Status, user.Username, user.Role))
}

func (a *app) updateSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SiteName, Timezone         string
		EmailAlerts, OfflineAlerts *bool
	}
	if !decode(w, r, &body) {
		return
	}
	body.SiteName = strings.TrimSpace(body.SiteName)
	if !valid(body.SiteName, 320) || !valid(body.Timezone, 100) || body.EmailAlerts == nil || body.OfflineAlerts == nil {
		http.Error(w, "settings fields are required", 400)
		return
	}
	if _, err := time.LoadLocation(body.Timezone); err != nil || body.Timezone == "Local" {
		http.Error(w, "invalid time zone", 400)
		return
	}
	var saved json.RawMessage
	if err := a.db.QueryRow(r.Context(), `UPDATE settings SET site_name=$1,timezone=$2,email_alerts=$3,offline_alerts=$4
 WHERE singleton RETURNING `+settingsJSON, body.SiteName, body.Timezone, body.EmailAlerts, body.OfflineAlerts).Scan(&saved); err != nil {
		accessError(w, "update_settings", err)
		return
	}
	log.Printf("platform access actor=%q operation=update_settings outcome=success", currentAccount(r).Username)
	writeJSON(w, http.StatusOK, saved)
}

func (a *app) image(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !identifier.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	var exists bool
	user := currentAccount(r)
	if err := a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM incidents i
  JOIN cameras c ON c.id=i.camera_id WHERE i.id=$1 AND camera_visible(c.created_by,$2,$3))`,
		id, user.Username, user.Role).Scan(&exists); err != nil {
		log.Printf("platform access actor=%q operation=incident_image target=%q outcome=query_failed: %v", user.Username, id, err)
		http.Error(w, "database unavailable", 503)
		return
	}
	if !exists {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeFile(w, r, filepath.Join(a.imageDir, id+".jpg"))
}

func validateEvent(id, camera string, timestamp int64) error {
	if !identifier.MatchString(id) || !identifier.MatchString(camera) || timestamp < 1 || time.UnixMilli(timestamp).After(time.Now().Add(time.Minute)) {
		return status.Error(codes.InvalidArgument, "invalid event identity or time")
	}
	return nil
}

func ingestError(err error) error {
	var dbError *pgconn.PgError
	if errors.As(err, &dbError) && dbError.Code == "23503" {
		return status.Error(codes.NotFound, "camera does not exist")
	}
	log.Printf("ingestion failed: %v", err)
	return status.Error(codes.Unavailable, "event could not be stored")
}

func (a *app) ReportIncident(ctx context.Context, e *events.IncidentEvent) (*events.Receipt, error) {
	if err := validateEvent(e.Id, e.CameraId, e.TimestampMs); err != nil {
		return nil, err
	}
	if !valid(e.Violation, 120) || (e.Severity != "High" && e.Severity != "Medium" && e.Severity != "Low") ||
		len(e.Jpeg) == 0 || len(e.Jpeg) > maxJPEG {
		return nil, status.Error(codes.InvalidArgument, "invalid incident")
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(e.Jpeg))
	if err != nil || config.Width > 4096 || config.Height > 4096 {
		return nil, status.Error(codes.InvalidArgument, "invalid JPEG")
	}
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, ingestError(err)
	}
	defer tx.Rollback(context.Background())
	inserted, err := tx.Exec(ctx, `INSERT INTO incidents (id,camera_id,violation,severity,occurred_at)
  VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, e.Id, e.CameraId, e.Violation, e.Severity, time.UnixMilli(e.TimestampMs))
	if err != nil {
		return nil, ingestError(err)
	}
	if inserted.RowsAffected() != 0 {
		tmp, err := os.CreateTemp(a.imageDir, ".event-*")
		if err != nil {
			return nil, ingestError(err)
		}
		defer os.Remove(tmp.Name())
		_, err = tmp.Write(e.Jpeg)
		closeErr := tmp.Close()
		if err != nil {
			return nil, ingestError(err)
		}
		if closeErr != nil {
			return nil, ingestError(closeErr)
		}
		if err := os.Rename(tmp.Name(), filepath.Join(a.imageDir, e.Id+".jpg")); err != nil {
			return nil, ingestError(err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, ingestError(err)
	}
	return &events.Receipt{}, nil
}

func (a *app) ObserveFrame(ctx context.Context, e *events.FrameObservation) (*events.Receipt, error) {
	if err := validateEvent(e.Id, e.CameraId, e.TimestampMs); err != nil {
		return nil, err
	}
	if e.Compliant > e.Workers || e.Workers > 10000 {
		return nil, status.Error(codes.InvalidArgument, "invalid worker counts")
	}
	saved, err := a.db.Exec(ctx, `WITH saved AS (
  INSERT INTO frame_samples (id,camera_id,observed_at,workers,compliant) VALUES ($1,$2,$3,$4,$5)
  ON CONFLICT DO NOTHING RETURNING camera_id, observed_at)
  UPDATE cameras SET last_seen=greatest(last_seen,saved.observed_at) FROM saved WHERE cameras.id=saved.camera_id`,
		e.Id, e.CameraId, time.UnixMilli(e.TimestampMs), int(e.Workers), int(e.Compliant))
	if err != nil {
		return nil, ingestError(err)
	}
	if saved.RowsAffected() != 0 {
		a.saveDetectionFrame(e)
	}
	return &events.Receipt{}, nil
}
