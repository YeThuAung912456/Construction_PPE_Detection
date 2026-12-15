package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"slices"
	"sort"

	"github.com/jackc/pgx/v5"
)

func rejectCameraSetting(w http.ResponseWriter, r *http.Request, message string, code int) {
	log.Printf("platform camera_settings actor=%q operation=%q camera=%q target=%q status=%d reason=%q",
		currentAccount(r).Username, r.Pattern, r.PathValue("id"), r.PathValue("username"), code, message)
	http.Error(w, message, code)
}

func (a *app) modelIDs() []string {
	ids := make([]string, 0, len(a.models))
	for id := range a.models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

func subset(values, choices []string) bool {
	for i, v := range values {
		if !slices.Contains(choices, v) || slices.Contains(values[:i], v) {
			return false
		}
	}
	return values != nil
}

func (a *app) modelGrants(w http.ResponseWriter, r *http.Request) {
	actor, target := currentAccount(r), r.PathValue("username")
	if actor.Role != "Owner" {
		rejectCameraSetting(w, r, "Owner permission required", 403)
		return
	}
	ctx := r.Context()
	tx, err := a.db.Begin(ctx)
	if err != nil {
		accessError(w, "model_grants_begin", err)
		return
	}
	defer tx.Rollback(context.Background())
	var role string
	err = tx.QueryRow(ctx, `SELECT role FROM platform_accounts WHERE username=$1 FOR UPDATE`, target).Scan(&role)
	if err == pgx.ErrNoRows || role == "Owner" {
		rejectCameraSetting(w, r, "managed account required", 404)
		return
	}
	if err != nil {
		accessError(w, "model_grants_account", err)
		return
	}
	if r.Method == http.MethodGet {
		queryJSON(w, tx.QueryRow(ctx, `SELECT COALESCE(jsonb_agg(model_id ORDER BY model_id),'[]') FROM model_grants WHERE username=$1 AND model_id=ANY($2)`, target, a.modelIDs()))
		return
	}
	var body struct{ Models []string }
	if !decode(w, r, &body) {
		return
	}
	if !subset(body.Models, a.modelIDs()) {
		rejectCameraSetting(w, r, "unknown or duplicate model", 400)
		return
	}
	if _, err = tx.Exec(ctx, `DELETE FROM model_grants WHERE username=$1`, target); err == nil {
		_, err = tx.Exec(ctx, `INSERT INTO model_grants SELECT $1,unnest($2::text[])`, target, body.Models)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		accessError(w, "save_model_grants", err)
		return
	}
	log.Printf("platform access actor=%q operation=save_model_grants account=%q models=%q", actor.Username, target, body.Models)
	w.WriteHeader(204)
}

func (a *app) configureDetection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ModelID  string
		Tools    []string
		SampleMs *int
	}
	if !decode(w, r, &body) {
		return
	}
	if body.SampleMs != nil && (*body.SampleMs < 100 || *body.SampleMs > 5000) {
		rejectCameraSetting(w, r, "sample interval must be 100 to 5000 milliseconds", 400)
		return
	}
	user, id := currentAccount(r), r.PathValue("id")
	ctx := r.Context()
	var visible, allowed bool
	err := a.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM cameras WHERE id=$1 AND camera_visible(created_by,$2,$3)),model_allowed($2,$4)`, id, user.Username, user.Role, body.ModelID).Scan(&visible, &allowed)
	if err != nil {
		accessError(w, "camera_detection_permissions", err)
		return
	}
	if !visible {
		rejectCameraSetting(w, r, "camera not found", 404)
		return
	}
	if body.ModelID != "" && !allowed {
		rejectCameraSetting(w, r, "model permission required", 403)
		return
	}
	model, ok := a.models[body.ModelID]
	if (!ok && body.ModelID != "") || !subset(body.Tools, model.Tools) {
		rejectCameraSetting(w, r, "invalid model or incompatible detection tools", 400)
		return
	}
	if len(body.Tools) > 0 && model.Path != "" {
		if info, err := os.Stat(model.Path); err != nil || !info.Mode().IsRegular() {
			rejectCameraSetting(w, r, "model file unavailable", 409)
			return
		}
	}
	queryJSON(w, a.db.QueryRow(ctx, `UPDATE cameras SET configured_by=$2, model_id=nullif($4,''),detection_tools=$5,sample_ms=$6
 WHERE id=$1 AND camera_visible(created_by,$2,$3) AND ($4='' OR model_allowed($2,$4)) RETURNING `+cameraJSON, id, user.Username, user.Role, body.ModelID, body.Tools, body.SampleMs))
}

func (a *app) assignCamera(w http.ResponseWriter, r *http.Request) {
	user := currentAccount(r)
	if user.Role != "Owner" {
		rejectCameraSetting(w, r, "Owner permission required", 403)
		return
	}
	var body struct{ Username string }
	if !decode(w, r, &body) {
		return
	}
	queryJSON(w, a.db.QueryRow(r.Context(), `UPDATE cameras SET created_by=nullif($2,'')
 WHERE id=$1 AND ($2='' OR EXISTS(SELECT 1 FROM platform_accounts WHERE username=$2 AND role<>'Owner')) RETURNING `+cameraJSON, r.PathValue("id"), body.Username))
}

const activeProfiles = `SELECT c.id,c.media_path,c.model_id,coalesce(c.detection_tools,m.classes),coalesce(c.sample_ms,0) FROM cameras c JOIN models m ON m.id=c.model_id LEFT JOIN platform_accounts actor ON actor.username=c.configured_by
 WHERE c.media_path IS NOT NULL AND (c.configured_by IS NULL OR (model_allowed(c.configured_by,c.model_id) AND camera_visible(c.created_by,actor.username,actor.role)))`

func (a *app) workerProfiles(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(r.Context(), activeProfiles)
	if err != nil {
		accessError(w, "worker_camera_profiles", err)
		return
	}
	defer rows.Close()
	type profile struct {
		inferenceModel
		SampleMs int `json:"sampleMs,omitempty"`
	}
	profiles := map[string]profile{}
	a.dynamicCameras.Range(func(key, _ any) bool {
		profiles[key.(string)] = profile{inferenceModel: inferenceModel{Format: "monitor", Tools: []string{}}}
		return true
	})
	for rows.Next() {
		var id, path, modelID string
		var selected []string
		var interval int
		if err := rows.Scan(&id, &path, &modelID, &selected, &interval); err != nil {
			accessError(w, "worker_camera_profile_decode", err)
			return
		}
		model, ok := a.models[modelID]
		if !ok || a.workerPath(id) != path || len(selected) == 0 || !subset(selected, model.Tools) {
			continue
		}
		model.Tools = selected
		profiles[id] = profile{model, interval}
	}
	if err := rows.Err(); err != nil {
		accessError(w, "worker_camera_profiles_read", err)
		return
	}
	writeJSON(w, 200, profiles)
}
