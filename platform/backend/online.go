package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"siteguard/internal/events"
)

var detectorClient = &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func addOnlineModel(models map[string]inferenceModel) error {
	raw := os.Getenv("DETECTOR_API_URL")
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return errors.New("online detector: DETECTOR_API_URL requires an HTTPS endpoint")
	}
	classes := strings.Split(env("DETECTOR_API_CLASSES", "Person,Car,Vehicle"), ",")
	for i := range classes {
		classes[i] = strings.TrimSpace(classes[i])
	}
	if !subset(classes, []string{"Person", "Car", "Vehicle", "Hard hat", "Safety vest", "Motion"}) {
		return errors.New("online detector: invalid DETECTOR_API_CLASSES")
	}
	models["online"] = inferenceModel{"Online detector", "online", "", classes}
	return nil
}

// Multipart JPEG input and pixel-coordinate predictions are shared by compatible provider adapters.
func requestPredictions(ctx context.Context, endpoint string, image []byte, width, height int, tools []string) (*events.DetectorObjects, error) {
	var payload bytes.Buffer
	form := multipart.NewWriter(&payload)
	file, err := form.CreateFormFile("image", "frame.jpg")
	if err != nil {
		return nil, err
	}
	if _, err = file.Write(image); err != nil {
		return nil, err
	}
	if err = form.Close(); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, &payload)
	if err != nil {
		return nil, errors.New("invalid provider request")
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	if key := os.Getenv("DETECTOR_API_KEY"); key != "" {
		if host := os.Getenv("DETECTOR_API_HOST"); host != "" {
			req.Header.Set("X-RapidAPI-Host", host)
			req.Header.Set("X-RapidAPI-Key", key)
		} else {
			req.Header.Set("Authorization", "Bearer "+key)
		}
	}
	resp, err := detectorClient.Do(req)
	if err != nil {
		return nil, errors.New("provider connection failed or timed out")
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("provider HTTP %d", resp.StatusCode)
	}
	var result struct {
		Success     *bool
		Predictions []struct {
			Label string
			XMin  int `json:"x_min"`
			YMin  int `json:"y_min"`
			XMax  int `json:"x_max"`
			YMax  int `json:"y_max"`
		}
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, (1<<20)+1))
	if err != nil || len(data) > 1<<20 || json.Unmarshal(data, &result) != nil || result.Predictions == nil || (result.Success != nil && !*result.Success) {
		return nil, errors.New("invalid provider predictions")
	}
	aliases := map[string]string{"person": "Person", "car": "Car", "vehicle": "Vehicle", "truck": "Vehicle", "bus": "Vehicle", "motorcycle": "Vehicle", "helmet": "Hard hat", "hard hat": "Hard hat", "vest": "Safety vest", "safety vest": "Safety vest", "motion": "Motion"}
	boxes := &events.DetectorObjects{}
	for _, p := range result.Predictions {
		label := aliases[strings.ToLower(p.Label)]
		if label == "Car" && !slices.Contains(tools, label) {
			label = "Vehicle"
		}
		if !slices.Contains(tools, label) {
			continue
		}
		if p.XMin < 0 || p.YMin < 0 || p.XMax > width || p.YMax > height || p.XMax <= p.XMin || p.YMax <= p.YMin {
			return nil, errors.New("provider returned invalid pixel coordinates")
		}
		boxes.Boxes = append(boxes.Boxes, &events.ObjectBox{Label: label, X: uint32(p.XMin), Y: uint32(p.YMin), Width: uint32(p.XMax - p.XMin), Height: uint32(p.YMax - p.YMin)})
		if len(boxes.Boxes) == 200 {
			break
		}
	}
	return boxes, nil
}

func (a *app) DetectOnline(ctx context.Context, image *events.DetectorImage) (*events.DetectorObjects, error) {
	model, ok := a.models["online"]
	if !ok || a.workerCameras[image.CameraId] == "" {
		return nil, status.Error(codes.PermissionDenied, "online inference unavailable for camera")
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(image.Jpeg))
	if err != nil || len(image.Jpeg) > maxJPEG || cfg.Width > 1920 || cfg.Height > 1080 {
		return nil, status.Error(codes.InvalidArgument, "invalid inference image")
	}
	var id, path, modelID string
	var tools []string
	var interval int
	err = a.db.QueryRow(ctx, activeProfiles+` AND c.id=$1 AND c.model_id='online'`, image.CameraId).Scan(&id, &path, &modelID, &tools, &interval)
	if err != nil || path != a.workerCameras[id] || len(tools) == 0 || !subset(tools, model.Tools) {
		return nil, status.Error(codes.PermissionDenied, "online inference disabled")
	}
	boxes, err := requestPredictions(ctx, os.Getenv("DETECTOR_API_URL"), image.Jpeg, cfg.Width, cfg.Height, tools)
	if err != nil {
		log.Printf("online_detector operation=infer camera=%q error=%v", id, err)
		return nil, status.Error(codes.Unavailable, err.Error())
	}
	return boxes, nil
}
