package main

import (
	"net/url"
	"reflect"
	"testing"
)

func TestDeviceSetupPublisherAddresses(t *testing.T) {
	t.Setenv("REGISTRY_MANAGEMENT_URL", "http://api:8000/internal/platform")
	t.Setenv("REGISTRY_MANAGEMENT_TOKEN", "test-management-token-32-characters")
	t.Setenv("PLATFORM_RTMP_ORIGIN", "rtmps://video.example.test:1936")
	t.Setenv("PLATFORM_RTSP_ORIGIN", "rtsps://video.example.test:8322")
	t.Setenv("PLATFORM_SRT_ORIGIN", "srt://[2001:db8::1]:8890")
	t.Setenv("PLATFORM_SRT_PASSPHRASE", "synthetic media passphrase")
	if got := deviceProtocols(); !reflect.DeepEqual(got, []string{"rtmp", "rtsp", "srt"}) {
		t.Fatalf("unexpected supported protocols: %v", got)
	}
	const stream = "CH-00000000000000000000000000000001"
	const password = "test+credential&value"
	setup := deviceSetup{Channels: []deviceChannelSetup{
		{Protocol: "rtmp", StreamID: stream, Password: password},
		{Protocol: "rtsp", StreamID: stream, Password: password},
		{Protocol: "srt", StreamID: stream, Password: password},
	}}
	setup.addAddresses()
	rtmp, _ := url.Parse(setup.Channels[0].Address)
	if rtmp.Scheme != "rtmps" || rtmp.Path != "/"+stream || rtmp.Query().Get("pass") != password {
		t.Fatal("RTMPS setup URL is not ready to paste")
	}
	rtsp, _ := url.Parse(setup.Channels[1].Address)
	decoded, _ := rtsp.User.Password()
	if rtsp.Scheme != "rtsps" || rtsp.User.Username() != stream || decoded != password {
		t.Fatal("RTSPS setup URL has incorrect credentials")
	}
	srt, _ := url.Parse(setup.Channels[2].Address)
	if srt.Hostname() != "2001:db8::1" || srt.Query().Get("mode") != "caller" ||
		srt.Query().Get("streamid") != "publish:"+stream+":"+stream+":"+password {
		t.Fatal("SRT Caller settings are incomplete")
	}
}

func TestDeviceOriginRejectsUnsupportedPathsAndCredentials(t *testing.T) {
	for _, value := range []string{"https://host:1935", "rtmp://host", "rtmp://host:0",
		"rtmp://secret@host:1935", "rtmp://host:1935/other", "rtmp://host:1935/?password=wrong"} {
		t.Setenv("PLATFORM_RTMP_ORIGIN", value)
		if deviceOrigin("rtmp") != nil {
			t.Fatal("unsafe publisher server configuration was accepted")
		}
	}
}
