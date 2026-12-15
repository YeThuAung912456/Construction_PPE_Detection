package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type registryChannel struct {
	StreamID  string  `json:"stream_id"`
	UnitID    string  `json:"unit_id"`
	Name      string  `json:"name"`
	Customer  string  `json:"customer"`
	Site      string  `json:"site"`
	AccountID *string `json:"platform_account_id"`
}

var registryStreamID = regexp.MustCompile(`^CH-[0-9a-f]{32}$`)

func (a *app) workerPath(id string) string {
	if path := a.workerCameras[id]; path != "" {
		return path
	}
	if path, ok := a.dynamicCameras.Load(id); ok {
		return path.(string)
	}
	return ""
}

func (a *app) discoverRegistryCameras(ctx context.Context) {
	origin, token := os.Getenv("REGISTRY_METADATA_URL"), os.Getenv("ENTERPRISE_INGRESS_TOKEN")
	if origin == "" || token == "" {
		log.Print("backend registry_discovery: configure metadata URL and Enterprise ingress token")
		return
	}
	client := &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		if err := a.syncDiscoveredCameras(ctx, client, origin, token); err != nil && ctx.Err() == nil {
			log.Printf("backend registry_discovery: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *app) syncDiscoveredCameras(ctx context.Context, client *http.Client, origin, token string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin, nil)
	if err != nil {
		return fmt.Errorf("invalid discovery endpoint")
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("discovery request failed; check Enterprise Registry connectivity")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("discovery request returned HTTP %d; check the Enterprise ingress token", resp.StatusCode)
	}
	var channels []registryChannel
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32768)).Decode(&channels); err != nil || channels == nil || len(channels) > 16 {
		return fmt.Errorf("Registry returned an invalid discovery snapshot")
	}
	ids := make([]string, 0, len(channels)+len(a.workerCameras))
	ingressSlots := 0
	for id, path := range a.workerCameras {
		ids = append(ids, id)
		if path != "site" {
			ingressSlots++
		}
	}
	next := make(map[string]registryChannel)
	for _, channel := range channels {
		id := channel.StreamID
		if !registryStreamID.MatchString(id) || channel.UnitID == "" {
			return fmt.Errorf("Registry returned invalid channel metadata")
		}
		if a.workerCameras[id] == "" && next[id].UnitID == "" && ingressSlots+len(next) < 16 {
			ids = append(ids, id)
			next[id] = channel
		}
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	tx, err := a.db.Begin(writeCtx)
	if err != nil {
		return fmt.Errorf("camera reconciliation failed; check database availability")
	}
	defer tx.Rollback(context.Background())
	for id, channel := range next {
		if _, err := tx.Exec(writeCtx, `INSERT INTO cameras
 (id,name,zone,location_group,model_id,media_path,registry_unit_id,registry_managed,created_by,configured_by)
 SELECT $1,$2,$3,$4,(SELECT model_id FROM platform_model WHERE $7::uuid IS NULL OR model_allowed(owner.username,model_id)),
   $5,$6,true,owner.username,owner.username
 FROM (SELECT 1) singleton LEFT JOIN platform_accounts owner ON owner.registry_account_id=$7
 ON CONFLICT (id) DO UPDATE SET media_path=EXCLUDED.media_path,registry_unit_id=EXCLUDED.registry_unit_id,registry_managed=true
 WHERE cameras.media_path IS DISTINCT FROM EXCLUDED.media_path
    OR cameras.registry_unit_id IS DISTINCT FROM EXCLUDED.registry_unit_id OR NOT cameras.registry_managed`,
			id, channel.Name, channel.Customer, channel.Site, "approved_"+id, channel.UnitID, channel.AccountID); err != nil {
			return fmt.Errorf("channel %s onboarding failed; check camera schema and database logs", id)
		}
	}
	if _, err := tx.Exec(writeCtx, `UPDATE cameras SET media_path=NULL,last_seen=NULL
 WHERE registry_managed AND media_path IS NOT NULL AND id <> ALL($1::text[])`, ids); err != nil {
		return fmt.Errorf("unassigned channel cleanup failed; check camera schema and database logs")
	}
	if err := tx.Commit(writeCtx); err != nil {
		return fmt.Errorf("camera reconciliation commit failed; check database logs")
	}
	a.dynamicCameras.Range(func(key, _ any) bool {
		if _, enabled := next[key.(string)]; !enabled {
			a.dynamicCameras.Delete(key)
		}
		return true
	})
	for id := range next {
		a.dynamicCameras.Store(id, "approved_"+id)
	}
	return nil
}

func refreshRegistryMetadata(ctx context.Context, db *pgxpool.Pool, cameras map[string]string) {
	var channels []string
	for id := range cameras {
		if registryStreamID.MatchString(id) {
			channels = append(channels, id)
		}
	}
	if len(channels) == 0 {
		return
	}
	origin, token := os.Getenv("REGISTRY_METADATA_URL"), os.Getenv("ENTERPRISE_INGRESS_TOKEN")
	if origin == "" || token == "" {
		log.Print("backend registry_metadata: configure REGISTRY_METADATA_URL and Enterprise ingress token")
		return
	}
	client := &http.Client{
		Timeout: 3 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		for _, id := range channels {
			if err := syncRegistryChannel(ctx, db, client, origin, token, id); err != nil && ctx.Err() == nil {
				log.Printf("backend registry_metadata channel=%s: %v", id, err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func syncRegistryChannel(ctx context.Context, db *pgxpool.Pool, client *http.Client, origin, token, id string) error {
	hex := id[3:]
	uuid := fmt.Sprintf("%s-%s-%s-%s-%s", hex[:8], hex[8:12], hex[12:16], hex[16:20], hex[20:])
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/"+uuid, nil)
	if err != nil {
		return fmt.Errorf("invalid metadata endpoint configuration")
	}
	request.Header.Set("Authorization", "Bearer "+token)
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("metadata request failed; check Enterprise Registry connectivity")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("Registry returned HTTP %d; check stream registration and ingress token", response.StatusCode)
	}
	var metadata registryChannel
	if err := json.NewDecoder(io.LimitReader(response.Body, 4096)).Decode(&metadata); err != nil || metadata.UnitID == "" {
		return fmt.Errorf("Registry returned invalid channel metadata")
	}
	updateCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	// Preserve locally edited camera metadata after initial import.
	if _, err := db.Exec(updateCtx, `UPDATE cameras SET registry_unit_id=$2,
 name=CASE WHEN registry_unit_id IS NULL AND name=id THEN $3 ELSE name END,
 zone=CASE WHEN registry_unit_id IS NULL AND zone='Unassigned' THEN $4 ELSE zone END,
 location_group=CASE WHEN registry_unit_id IS NULL AND location_group='' THEN $5 ELSE location_group END
 WHERE id=$1 AND registry_unit_id IS DISTINCT FROM $2`, id, metadata.UnitID, metadata.Name, metadata.Customer, metadata.Site); err != nil {
		return fmt.Errorf("camera metadata write failed; check database availability and camera schema")
	}
	return nil
}
