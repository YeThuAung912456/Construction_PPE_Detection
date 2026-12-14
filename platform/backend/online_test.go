package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOnlineToolContract(t *testing.T) {
	t.Setenv("DETECTOR_API_KEY", "test-only")
	t.Setenv("DETECTOR_API_HOST", "example.test")
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-RapidAPI-Key") != "test-only" || r.Header.Get("X-RapidAPI-Host") != "example.test" {
			t.Error("missing provider headers")
		}
		image, _, err := r.FormFile("image")
		if err != nil {
			t.Error("missing multipart image")
			return
		}
		image.Close()
		fmt.Fprint(w, `{"predictions":[{"label":"car","x_min":1,"y_min":2,"x_max":11,"y_max":14},{"label":"person","x_min":2,"y_min":2,"x_max":10,"y_max":10}]}`)
	}))
	defer provider.Close()
	reply, err := requestPredictions(context.Background(), provider.URL, []byte("fixture"), 20, 20, []string{"Vehicle"})
	if err != nil || len(reply.Boxes) != 1 || reply.Boxes[0].Label != "Vehicle" || reply.Boxes[0].Width != 10 {
		t.Fatalf("unexpected detector result %v %v", reply, err)
	}
}

func TestProviderErrors(t *testing.T) {
	for _, body := range []string{`{"success":false}`, `{"predictions":[{"label":"car","x_min":0,"y_min":1,"x_max":999,"y_max":2}]}`} {
		provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, body) }))
		_, err := requestPredictions(context.Background(), provider.URL, nil, 20, 20, []string{"Car"})
		provider.Close()
		if err == nil {
			t.Fatal("invalid provider response accepted")
		}
	}
	if subset([]string{"Car"}, []string{"Person"}) || subset([]string{"Person", "Person"}, []string{"Person"}) {
		t.Fatal("invalid tools accepted")
	}
}
