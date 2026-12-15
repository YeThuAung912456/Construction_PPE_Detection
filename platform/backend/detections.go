package main

import (
	"bytes"
	"image/jpeg"
	"log"
	"net/http"
	"time"

	"siteguard/internal/events"
)

type detectionBox struct {
	X          uint32 `json:"x"`
	Y          uint32 `json:"y"`
	Width      uint32 `json:"width"`
	Height     uint32 `json:"height"`
	HardHat    bool   `json:"hardHat"`
	SafetyVest bool   `json:"safetyVest"`
	TrackID    uint32 `json:"trackId,omitempty"`
}

type detectionPreview struct {
	CapturedAt time.Time           `json:"capturedAt"`
	JPEG       []byte              `json:"jpeg"`
	Width      int                 `json:"width"`
	Height     int                 `json:"height"`
	Objects    []*events.ObjectBox `json:"objects"`
	People     []detectionBox      `json:"people"`
}

func (a *app) saveDetectionFrame(e *events.FrameObservation) {
	if len(e.PreviewJpeg) == 0 {
		return
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(e.PreviewJpeg))
	if err != nil || len(e.PreviewJpeg) > 512*1024 || len(e.Objects) > 200 || len(e.People) > 200 ||
		config.Width > 1920 || config.Height > 1080 {
		log.Printf("platform detection_preview camera=%q operation=store outcome=invalid_frame", e.CameraId)
		return
	}
	frame := detectionPreview{CapturedAt: time.UnixMilli(e.TimestampMs), JPEG: e.PreviewJpeg,
		Width: config.Width, Height: config.Height, People: make([]detectionBox, 0, len(e.People))}
	width, height := uint32(config.Width), uint32(config.Height)
	for _, box := range e.Objects {
		if box == nil || !valid(box.Label, 32) || box.Width == 0 || box.Height == 0 || box.X >= width || box.Y >= height || box.Width > width-box.X || box.Height > height-box.Y {
			log.Printf("platform detection_preview camera=%q operation=store outcome=invalid_object", e.CameraId)
			return
		}
		frame.Objects = append(frame.Objects, box)
	}
	for _, box := range e.People {
		if box == nil || box.Width == 0 || box.Height == 0 ||
			box.X >= width || box.Y >= height || box.Width > width-box.X || box.Height > height-box.Y {
			log.Printf("platform detection_preview camera=%q operation=store outcome=invalid_box", e.CameraId)
			return
		}
		frame.People = append(frame.People, detectionBox{
			X: box.X, Y: box.Y, Width: box.Width, Height: box.Height, HardHat: box.HardHat, SafetyVest: box.SafetyVest,
			TrackID: box.TrackId,
		})
	}
	a.detectionFrames.Store(e.CameraId, frame)
}

func (a *app) detectionFrame(w http.ResponseWriter, r *http.Request) {
	user, id := currentAccount(r), r.PathValue("id")
	var allowed bool
	err := a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM cameras
 WHERE id=$1 AND camera_visible(created_by,$2,$3))`, id, user.Username, user.Role).Scan(&allowed)
	if err != nil {
		accessError(w, "read_detection_preview", err)
		return
	}
	if !allowed {
		http.NotFound(w, r)
		return
	}
	value, ok := a.detectionFrames.Load(id)
	if !ok || time.Since(value.(detectionPreview).CapturedAt) > 20*time.Second {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, http.StatusOK, value)
}
