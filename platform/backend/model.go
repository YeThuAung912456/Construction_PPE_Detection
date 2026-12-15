package main

import (
	"context"
	"log"
	"net/http"
	"os"

	"github.com/jackc/pgx/v5"
)

type inferenceModel struct {
	Name   string   `json:"-"`
	Format string   `json:"format"`
	Path   string   `json:"path"`
	Tools  []string `json:"tools"`
}

func modelCatalog(defaultFormat string) map[string]inferenceModel {
	models := map[string]inferenceModel{
		"ppe-yolox":  {"YOLOX PPE", "yolox", "/models/ppe.onnx", []string{"Person", "Hard hat", "Safety vest"}},
		"ppe-yolo11": {"Finalboss YOLO11m", "yolo11", "/models/finalboss.onnx", []string{"Person", "Hard hat", "Safety vest"}},
	}
	if info, err := os.Stat("/models/objects.onnx"); err == nil && info.Mode().IsRegular() {
		models["objects-onnx"] = inferenceModel{"Object detector", "coco", "/models/objects.onnx", []string{"Person", "Car", "Vehicle"}}
	}
	models["motion"] = inferenceModel{"Motion", "motion", "", []string{"Motion"}}
	id := "ppe-" + defaultFormat
	configured := models[id]
	configured.Path = env("MODEL_PATH", configured.Path)
	models[id] = configured
	tracked := models["ppe-yolo11"]
	tracked.Name = "Finalboss YOLO11m + ByteTrack"
	tracked.Format = "yolo11-bytetrack"
	models["ppe-yolo11-bytetrack"] = tracked
	return models
}

func updateModelStatus(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, `UPDATE models SET status=CASE WHEN id=$1 THEN 'Production' ELSE 'Available' END
 WHERE id IN ('ppe-yolox','ppe-yolo11')`, id)
	return err
}

func (a *app) selectModel(w http.ResponseWriter, r *http.Request) {
	if currentAccount(r).Role != "Owner" {
		http.Error(w, "Owner permission required", 403)
		return
	}
	var body struct{ ModelID string }
	if !decode(w, r, &body) {
		return
	}
	model, found := a.models[body.ModelID]
	if !found || (model.Format != "yolox" && model.Format != "yolo11") {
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
