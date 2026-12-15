package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type deviceChannelSetup struct {
	Name            string `json:"name"`
	Number          int    `json:"number"`
	UnitID          string `json:"unit_id"`
	StreamID        string `json:"stream_id"`
	Password        string `json:"publisher_password"`
	Protocol        string `json:"protocol"`
	Server          string `json:"server,omitempty"`
	Port            string `json:"port,omitempty"`
	Address         string `json:"address,omitempty"`
	StreamKey       string `json:"stream_key,omitempty"`
	MediaPassphrase string `json:"media_passphrase,omitempty"`
}

type deviceSetup struct {
	UnitID   string               `json:"device_unit_id"`
	Kind     string               `json:"kind"`
	Channels []deviceChannelSetup `json:"channels"`
}

var registryManagementHTTP = &http.Client{
	Timeout:       12 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
}

func deviceOrigin(protocol string) *url.URL {
	var address string
	switch protocol {
	case "rtmp":
		address = os.Getenv("PLATFORM_RTMP_ORIGIN")
	case "rtsp":
		address = os.Getenv("PLATFORM_RTSP_ORIGIN")
	case "srt":
		address = os.Getenv("PLATFORM_SRT_ORIGIN")
	default:
		return nil
	}
	target, err := url.Parse(strings.TrimSpace(address))
	if err != nil || target.Hostname() == "" || target.User != nil || target.RawQuery != "" ||
		target.ForceQuery || target.Fragment != "" || (target.Path != "" && target.Path != "/") {
		return nil
	}
	allowed := target.Scheme == protocol || (protocol != "srt" && target.Scheme == protocol+"s")
	port, portErr := strconv.Atoi(target.Port())
	if !allowed || portErr != nil || port < 1 || port > 65535 {
		return nil
	}
	if protocol == "srt" && (len(os.Getenv("PLATFORM_SRT_PASSPHRASE")) < 10 || len(os.Getenv("PLATFORM_SRT_PASSPHRASE")) > 79) {
		return nil
	}
	return target
}

func deviceProtocols() []string {
	if os.Getenv("REGISTRY_MANAGEMENT_URL") == "" || len(os.Getenv("REGISTRY_MANAGEMENT_TOKEN")) < 32 {
		return nil
	}
	protocols := []string{}
	for _, candidate := range []string{"rtmp", "rtsp", "srt"} {
		if deviceOrigin(candidate) != nil {
			protocols = append(protocols, candidate)
		}
	}
	return protocols
}

func (setup *deviceSetup) addAddresses() {
	for i := range setup.Channels {
		channel := &setup.Channels[i]
		target := deviceOrigin(channel.Protocol)
		if target == nil {
			continue
		}
		channel.Server, channel.Port = target.Hostname(), target.Port()
		target.Host = net.JoinHostPort(channel.Server, channel.Port)
		target.Path = "/" + channel.StreamID
		query := url.Values{}
		switch channel.Protocol {
		case "rtmp":
			query.Set("user", channel.StreamID)
			query.Set("pass", channel.Password)
		case "rtsp":
			target.User = url.UserPassword(channel.StreamID, channel.Password)
		case "srt":
			channel.StreamKey = "publish:" + channel.StreamID + ":" + channel.StreamID + ":" + channel.Password
			channel.MediaPassphrase = os.Getenv("PLATFORM_SRT_PASSPHRASE")
			target.Path = ""
			query.Set("mode", "caller")
			query.Set("streamid", channel.StreamKey)
			query.Set("passphrase", channel.MediaPassphrase)
		}
		target.RawQuery = query.Encode()
		channel.Address = target.String()
	}
}

func registryManagement(w http.ResponseWriter, ctx context.Context, path string, body any) (deviceSetup, bool) {
	var setup deviceSetup
	origin, token := os.Getenv("REGISTRY_MANAGEMENT_URL"), os.Getenv("REGISTRY_MANAGEMENT_TOKEN")
	if origin == "" || len(token) < 32 {
		http.Error(w, "Device provisioning is unavailable on this deployment", http.StatusServiceUnavailable)
		return setup, false
	}
	payload, err := json.Marshal(body)
	if err != nil {
		http.Error(w, "Invalid device setup request", http.StatusBadRequest)
		return setup, false
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+path, bytes.NewReader(payload))
	if err != nil {
		log.Print("backend device_setup operation=registry_request error=invalid_endpoint")
		http.Error(w, "Device provisioning is unavailable", http.StatusServiceUnavailable)
		return setup, false
	}
	request.Header.Set("Authorization", "Bearer "+token)
	request.Header.Set("Content-Type", "application/json")
	response, err := registryManagementHTTP.Do(request)
	if err != nil {
		log.Print("backend device_setup operation=registry_request error=unreachable")
		http.Error(w, "Device Registry request did not finish. Retry the same form before creating another device.", http.StatusServiceUnavailable)
		return setup, false
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK, http.StatusCreated:
	case http.StatusConflict:
		http.Error(w, "This device was already created. Find its channels and generate setup credentials again.", http.StatusConflict)
		return setup, false
	case http.StatusNotFound:
		http.Error(w, "Registry channel was not found", http.StatusNotFound)
		return setup, false
	case http.StatusUnprocessableEntity:
		http.Error(w, "Check device details and channel count", http.StatusBadRequest)
		return setup, false
	default:
		log.Printf("backend device_setup operation=registry_response status=%d; check Registry configuration and API logs", response.StatusCode)
		http.Error(w, "Device Registry request failed", http.StatusServiceUnavailable)
		return setup, false
	}
	err = json.NewDecoder(io.LimitReader(response.Body, 65536)).Decode(&setup)
	if err != nil || len(setup.Channels) == 0 || len(setup.Channels) > 16 {
		log.Print("backend device_setup operation=registry_response error=invalid_body")
		http.Error(w, "Invalid response from Device Registry", http.StatusBadGateway)
		return setup, false
	}
	for _, channel := range setup.Channels {
		if !registryStreamID.MatchString(channel.StreamID) || channel.Password == "" {
			log.Print("backend device_setup operation=registry_response error=invalid_channel")
			http.Error(w, "Invalid channel returned by Device Registry", http.StatusBadGateway)
			return setup, false
		}
	}
	setup.addAddresses()
	w.Header().Set("Cache-Control", "no-store")
	return setup, true
}

func (a *app) provisionDevice(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name      string `json:"name"`
		Customer  string `json:"customer"`
		Group     string `json:"group"`
		Kind      string `json:"kind"`
		Protocol  string `json:"protocol"`
		Channels  int    `json:"channels"`
		RequestID string `json:"request_id"`
		AccountID string `json:"account_id"`
	}
	if !decode(w, r, &body) {
		return
	}
	body.Name, body.Customer, body.Group = strings.TrimSpace(body.Name), strings.TrimSpace(body.Customer), strings.TrimSpace(body.Group)
	if body.Group == "" {
		body.Group = "Default"
	}
	if !valid(body.Name, 320) || !valid(body.Customer, 320) || !valid(body.Group, 320) ||
		!valid(body.RequestID, 36) || body.Channels < 1 || body.Channels > 16 ||
		(body.Kind != "NVR" && (body.Kind != "CCTV" || body.Channels != 1)) || deviceOrigin(body.Protocol) == nil {
		http.Error(w, "Check device name, customer, publish protocol and channel count", http.StatusBadRequest)
		return
	}
	user := currentAccount(r)
	if err := a.db.QueryRow(r.Context(), "SELECT registry_account_id::text FROM platform_accounts WHERE username=$1", user.Username).Scan(&body.AccountID); err != nil {
		accessError(w, "provision_device_account", err)
		return
	}
	setup, ok := registryManagement(w, r.Context(), "/devices", body)
	if !ok {
		return
	}
	// Keep queued channels visible before an ingress slot is available.
	for _, channel := range setup.Channels {
		if _, err := a.db.Exec(r.Context(), `INSERT INTO cameras
 (id,name,zone,location_group,model_id,created_by,configured_by,registry_unit_id,registry_managed)
 SELECT $1,$2,$3,$4,(SELECT model_id FROM platform_model WHERE model_allowed(account.username,model_id)),
        account.username,account.username,$5,true
 FROM platform_accounts account WHERE account.registry_account_id=$6
 ON CONFLICT (id) DO NOTHING`, channel.StreamID, channel.Name, body.Customer, body.Group, channel.UnitID, body.AccountID); err != nil {
			log.Printf("backend device_setup operation=inventory_sync channel=%s; discovery will retry", channel.StreamID)
		}
	}
	writeJSON(w, http.StatusCreated, setup)
}

func (a *app) rotateDeviceCredential(w http.ResponseWriter, r *http.Request) {
	id, user := r.PathValue("id"), currentAccount(r)
	var allowed bool
	if !registryStreamID.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	if err := a.db.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM cameras
 WHERE id=$1 AND registry_unit_id IS NOT NULL AND camera_visible(created_by,$2,$3))`,
		id, user.Username, user.Role).Scan(&allowed); err != nil {
		accessError(w, "rotate_device_lookup", err)
		return
	}
	if !allowed {
		http.NotFound(w, r)
		return
	}
	h := id[3:]
	channelUUID := fmt.Sprintf("%s-%s-%s-%s-%s", h[:8], h[8:12], h[12:16], h[16:20], h[20:])
	if setup, ok := registryManagement(w, r.Context(), "/channels/"+channelUUID+"/credential", nil); ok {
		writeJSON(w, http.StatusOK, setup)
	}
}
