package apply

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/humatest"

	"github.com/adityajainlabs/ipo-kasauti/backend-go/internal/auth"
	"github.com/adityajainlabs/ipo-kasauti/backend-go/internal/eipo"
)

func TestAllotmentFetchSaveAndThrottle(t *testing.T) {
	nse := &fakeNSE{addFn: success}
	s, st, app := submitted(t, nse)
	ctx := context.Background()

	// NSE ke paas abhi nahi.
	v, err := s.Allotment(ctx, alice, app.ID)
	if err != nil || v.Status != "not_available" || nse.allots.Load() != 1 || v.CheckedAt == nil {
		t.Fatalf("%v %+v", err, v)
	}
	// 5 min ke andar dobara: NSE call nahi.
	s.Now = func() time.Time { return openTime.Add(time.Minute) }
	if _, err := s.Allotment(ctx, alice, app.ID); err != nil || nse.allots.Load() != 1 {
		t.Fatal("throttle")
	}
	nse.allotFn = func() ([]eipo.Allotment, error) {
		return []eipo.Allotment{
			{ApplicationNumber: "OTHER0000000001", AllotedQuantity: eipo.NewNumber(500), Price: eipo.NewNumber(152)},
			{ApplicationNumber: eipo.Text(app.Number), AllotedQuantity: eipo.NewNumber(98), Price: eipo.NewNumber(152)},
		}, nil
	}
	s.Now = func() time.Time { return openTime.Add(10 * time.Minute) }
	v, err = s.Allotment(ctx, alice, app.ID)
	if err != nil || v.Status != "allotted" || *v.AllottedQuantity != 98 || *v.Price != 152 || *v.Amount != 14896 || nse.allots.Load() != 2 {
		t.Fatalf("%v %+v", err, v)
	}
	// Nateeja mil gaya: aage kabhi NSE nahi.
	s.Now = func() time.Time { return openTime.Add(24 * time.Hour) }
	if _, err := s.Allotment(ctx, alice, app.ID); err != nil || nse.allots.Load() != 2 {
		t.Fatal("final result refetched")
	}
	got, _ := s.Get(ctx, alice, app.ID)
	if b, _ := json.Marshal(View(got)); !strings.Contains(string(b), `"allotment":{"status":"allotted","allotted_quantity":98`) {
		t.Fatal(string(b))
	}
	if strings.Contains(strings.Join(st.events, "\n"), "OTHER") {
		t.Fatal("other applications in events")
	}
}

func TestAllotmentRules(t *testing.T) {
	nse := &fakeNSE{addFn: success}
	s, st, app := submitted(t, nse)
	ctx := context.Background()
	if _, err := s.Allotment(ctx, bob, app.ID); apiCode(err) != "not_found" {
		t.Fatal(err)
	}
	nse.allotFn = func() ([]eipo.Allotment, error) { return nil, &eipo.Error{Op: "allotment-fetch", Msg: "HTTP 500"} }
	if _, err := s.Allotment(ctx, alice, app.ID); apiCode(err) != "service_unavailable" {
		t.Fatal(err)
	}
	nse.allotFn = func() ([]eipo.Allotment, error) {
		return []eipo.Allotment{{ApplicationNumber: eipo.Text(app.Number), AllotedQuantity: eipo.NewNumber(0), Price: eipo.NewNumber(152)}}, nil
	}
	if v, err := s.Allotment(ctx, alice, app.ID); err != nil || v.Status != "not_allotted" {
		t.Fatal(err, v)
	}
	st.apps[app.ID].Status = "failed"
	if _, err := s.Allotment(ctx, alice, app.ID); apiCode(err) != "no_allotment" {
		t.Fatal(err)
	}
}

func TestAllotmentDryRunIsFake(t *testing.T) {
	nse := &fakeNSE{}
	s, _, _ := newService(t, nse)
	s.NSE, s.DryRun = &DryRunNSE{Now: func() time.Time { return openTime }}, true
	r, _ := s.Submit(context.Background(), alice, "key-00000001", body())
	v, err := s.Allotment(context.Background(), alice, r.App.ID)
	if err != nil || v.Status != "allotted" || !v.DryRun || *v.AllottedQuantity != 98 || *v.Price != 152 || nse.allots.Load() != 0 {
		t.Fatalf("%v %+v", err, v)
	}
}

func TestHTTPAllotment(t *testing.T) {
	s, _, app := submitted(t, &fakeNSE{addFn: success})
	_, api := humatest.New(t)
	g := huma.NewGroup(api, "/api/v1")
	auth.Protect(api, g, func() *auth.Verifier { return nil }, &auth.DevLogin{Token: strings.Repeat("d", 40), User: alice})
	RegisterAllotment(g, func() *Service { return s })
	resp := api.Get("/api/v1/applications/"+app.ID+"/allotment", "Authorization: Bearer "+strings.Repeat("d", 40))
	if resp.Code != http.StatusOK || !strings.Contains(resp.Body.String(), `"status":"not_available"`) {
		t.Fatal(resp.Code, resp.Body.String())
	}
}

// Admin: kisi ki bhi application, wahi niyam; event me sirf hamari row ke aankde.
func TestAllotmentForAdmin(t *testing.T) {
	nse := &fakeNSE{addFn: success}
	s, st, app := submitted(t, nse)
	ctx := context.Background()
	nse.allotFn = func() ([]eipo.Allotment, error) {
		return []eipo.Allotment{
			{ApplicationNumber: "OTHER0000000001", AllotedQuantity: eipo.NewNumber(500), Price: eipo.NewNumber(152)},
			{ApplicationNumber: eipo.Text(app.Number), AllotedQuantity: eipo.NewNumber(98), Price: eipo.NewNumber(152)},
		}, nil
	}
	if err := s.AllotmentFor(ctx, alice.ID, app.ID); err != nil || nse.allots.Load() != 1 {
		t.Fatal(err, nse.allots.Load())
	}
	if got := st.apps[app.ID]; got.AllottedQuantity == nil || *got.AllottedQuantity != 98 || *got.AllotmentPaise != 15200 {
		t.Fatalf("%+v", got)
	}
	ev := strings.Join(st.events, "\n")
	if !strings.Contains(ev, `nse.allotment.fetch {"allotted_quantity":98,"found":true,"nse_rows":2,"price":152}`) || strings.Contains(ev, "OTHER") {
		t.Fatal(ev)
	}
	// Nateeja mil gaya: dobara NSE nahi. Doosre user ki id se nahi milti.
	if err := s.AllotmentFor(ctx, alice.ID, app.ID); err != nil || nse.allots.Load() != 1 {
		t.Fatal("refetched")
	}
	if err := s.AllotmentFor(ctx, bob.ID, app.ID); apiCode(err) != "not_found" {
		t.Fatal(err)
	}
}
