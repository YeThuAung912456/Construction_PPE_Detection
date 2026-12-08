package main

import (
	"context"
	"log"
	"net/http"
	"os"

	"github.com/jackc/pgx/v5"
)

type inferenceModel struct {
	Name   string `json:"-"`
	Format string `json:"format"`
	Path   string `json:"path"`
}

func modelCatalog(defaultFormat string) map[string]inferenceModel {
	models := map[string]inferenceModel{
		"ppe-yolox":  {"YOLOX PPE", "yolox", "/models/ppe.onnx"},
		"ppe-yolo11": {"Finalboss YOLO11m", "yolo11", "/models/finalboss.onnx"},
	}
	id := "ppe-" + defaultFormat
	configured := models[id]
	configured.Path = env("MODEL_PATH", configured.Path)
	models[id] = configured
	return models
}

func updateModelStatus(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, `UPDATE models SET status=CASE WHEN id=$1 THEN 'Production' ELSE 'Available' END
 WHERE id IN ('ppe-yolox','ppe-yolo11')`, id)
	return err
}

func (a *app) selectModel(w http.ResponseWriter, r *http.Request) {
	var body struct{ ModelID string }
	if !decode(w, r, &body) {
		return
	}
	model, found := a.models[body.ModelID]
	if !found {
		http.Error(w, "unknown inference model", 400)
		return
	}
	if info, err := os.Stat(model.Path); err != nil || !info.Mode().IsRegular() {
		log.Printf("platform access actor=%q operation=select_model target=%q outcome=model_file_unavailable", currentAccount(r).Username, body.ModelID)
		http.Error(w, "model file unavailable", 409)
		return
	}
	ctx := r.Context()
	tx, err := a.db.Begin(ctx)
	if err != nil {
		accessError(w, "select_model_begin", err)
		return
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(ctx, `UPDATE platform_model SET model_id=$1 WHERE singleton`, body.ModelID); err == nil {
		err = updateModelStatus(ctx, tx, body.ModelID)
	}
	if err == nil {
		_, err = tx.Exec(ctx, `UPDATE cameras SET model_id=$1 WHERE id=$2 AND media_path=$3`, body.ModelID,
			env("BOOTSTRAP_CAMERA_ID", "CAM-01"), env("BOOTSTRAP_MEDIA_PATH", "site"))
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		accessError(w, "select_model_save", err)
		return
	}
	log.Printf("platform access actor=%q operation=select_model target=%q outcome=saved", currentAccount(r).Username, body.ModelID)
	writeJSON(w, 200, map[string]string{"modelId": body.ModelID})
}

func (a *app) workerModel(w http.ResponseWriter, r *http.Request) {
	var id string
	if err := a.db.QueryRow(r.Context(), `SELECT model_id FROM platform_model WHERE singleton`).Scan(&id); err != nil {
		accessError(w, "worker_model_lookup", err)
		return
	}
	writeJSON(w, 200, a.models[id])
}
