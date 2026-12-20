#!/usr/bin/env bash
# Round-4 interactability checks sourced by tools/verify/verify-emulator.sh near the end of the
# run (after the round-3 direction block, before the final pidof/logcat/cleanup).
#
# Sourced contract: never call exit/trap/set -e; every check records exactly one PASS/FAIL/SKIP
# through record(); helpers are prefixed r4_ and reuse the harness helpers already in scope.

ROUND4_UI_CHECK_IDS="rosebuttonBridgeConnect directionImageEditDryRun directionSelfImproveHistory directionDualsenseReplay studioShareTap studioCatalogRefreshDefaultModel"

# Interface-absence handling: on the 0.3.0 baseline APK a missing round-4 control is an honest
# SKIP; on 0.3.1+ the contract requires the surface, so absence is a FAIL.
R4_APP_VERSION=""
if [ -n "${WORK_DIR:-}" ] && [ -f "$WORK_DIR/dumpsys-package.txt" ]; then
  R4_APP_VERSION="$(grep -o 'versionName=[^ ]*' "$WORK_DIR/dumpsys-package.txt" 2>/dev/null | head -n 1 | cut -d= -f2 || true)"
fi
r4_skip_or_fail() { # id reason
  case "${R4_APP_VERSION:-}" in
    0.3.0) record SKIP "$1" "$2" ;;
    *) record FAIL "$1" "required interface absent on APK version=${R4_APP_VERSION:-unknown}: $2" ;;
  esac
}

r4_ui_has_id() { # outfile id
  grep -q "resource-id=\"${2:-}\"" "${1:-/dev/null}" 2>/dev/null
}

r4_ui_text_by_id() { # outfile id
  grep -o "<node[^>]*resource-id=\"${2:-}\"[^>]*>" "${1:-/dev/null}" 2>/dev/null \
    | head -n 1 | sed -n 's/.* text="\([^"]*\)".*/\1/p'
}

r4_ui_match_text() { # outfile extended-regex
  grep -o 'text="[^"]*"' "${1:-/dev/null}" 2>/dev/null \
    | sed 's/^text="//; s/"$//' | grep -E -m1 "${2:-.}" || true
}

r4_json_field() { # jsonfile key (top-level scalar/object)
  "${NODE_BIN:-node}" -e '
const fs=require("fs");
try {
  const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  const v=j && j[process.argv[2]];
  if (v===undefined||v===null) {}
  else if (typeof v==="object") process.stdout.write(JSON.stringify(v));
  else process.stdout.write(String(v));
} catch {}
' "${1:-}" "${2:-}" 2>/dev/null || true
}

r4_cdp_eval() { # exprfile outfile timeout_ms
  local expr="$1" out="$2" tmo="${3:-20000}"
  "${NODE_BIN:-node}" "${CDP_SCRIPT:-}" --port "${HOST_CDP_PORT:-5291}" --expr-file "$expr" --timeout-ms "$tmo" \
    > "$out" 2>"${out}.err"
}

r4_init_viewport() {
  local wm sz
  wm="$(rom_timeout 20 shell wm size 2>/dev/null | tr -d '\r' | awk -F': ' '/Physical size/ {print $2; exit}' || true)"
  SW=540; SH=960
  case "$wm" in
    [0-9]*x[0-9]*) sz="$wm"; SW="${sz%x*}"; SH="${sz#*x}" ;;
  esac
  UI_CX=$((SW / 2))
  UI_Y_DOWN_START=$((SH * 80 / 100))
  UI_Y_DOWN_END=$((SH * 33 / 100))
  UI_Y_UP_START=$((SH * 33 / 100))
  UI_Y_UP_END=$((SH * 80 / 100))
  DUMP="${DUMP:-$WORK_DIR/ui-live.xml}"
}

r4_open_direction() {
  local out="$R4_DIR/r4-nav.xml"
  if ui_dump_to "$out" 2>/dev/null && validator uihas "$out" "Platform plan" "Spatial direction" >/dev/null 2>&1; then
    return 0
  fi
  tap_tab studio "OpenDesign Generate" || return 1
  ui_wait_studio_ready "$DUMP" 30 || true
  ui_page_up
  ui_page_up
  ui_tap_raw_selector id:studio-direction-link "$DUMP" >/dev/null || return 1
  ui_poll_has "Platform plan" "$DUMP" 18 0.7 || return 1
  ui_poll_has "Spatial direction" "$DUMP" 6 0.5 >/dev/null 2>&1 || true
  sleep 0.3
  return 0
}

r4_ensure_bridge_http() {
  local i
  ensure_adb_forward || true
  for i in 1 2 3 4 5; do
    http_get /health "$R4_DIR/r4-health.json"
    [ "$HTTP_CODE" = "200" ] && return 0
    ensure_adb_forward || true
    sleep 0.5
  done
  return 1
}

r4_resumed_line() {
  rom_timeout 25 shell dumpsys activity activities 2>/dev/null | tr -d '\r' \
    | grep -m1 -E 'ResumedActivity|topResumedActivity' || true
}

# 1. rosebutton tab: open the local bridge form, connect, observe success/failure text.
r4_check_rosebutton() {
  local out="$DUMP" url_val token_val prefill="no" outcome="" snippet t opened
  if ! tap_tab rosebutton "rosebutton — what your input becomes"; then
    record FAIL rosebuttonBridgeConnect "rosebutton tab not reachable"
    return 0
  fi
  # Mobile layout hides the bridge form inside the "More" panel (<section id="more">):
  # open the More section first, then expand the "Connect local bridge" <details> summary.
  ui_dump_to "$out" || true
  opened=0
  if r4_ui_has_id "$out" "rb-bridge-url-1"; then opened=1; fi
  if [ "$opened" -ne 1 ]; then
    ui_tap_selector "texteq:More" "$out" down 4 >/dev/null 2>&1 \
      || ui_tap_selector "text:More" "$out" down 6 >/dev/null 2>&1 \
      || true
    sleep 0.6
    ui_dump_to "$out" || true
    if ! ui_scroll_soft "text:Connect local bridge" "$out" up 12 >/dev/null 2>&1; then
      if ! ui_scroll_soft "text:Connect local bridge" "$out" down 12 >/dev/null 2>&1; then
        # Retry opening the More panel from the bottom Sections bar, then look again.
        ui_tap_selector "text:More" "$out" down 16 >/dev/null 2>&1 || true
        sleep 0.6
        ui_scroll_soft "text:Connect local bridge" "$out" up 12 >/dev/null 2>&1 \
          || ui_scroll_soft "text:Connect local bridge" "$out" down 12 >/dev/null 2>&1 || {
            r4_skip_or_fail rosebuttonBridgeConnect "Connect local bridge summary/form absent (More panel + details)"
            return 0
          }
      fi
    fi
    ui_tap_selector "text:Connect local bridge" "$out" down 4 >/dev/null 2>&1 \
      || ui_tap_selector_center "text:Connect local bridge" "$out" down 4 >/dev/null 2>&1 \
      || true
    sleep 0.5
    for t in 1 2 3 4 5 6; do
      if ui_dump_to "$out" && r4_ui_has_id "$out" "rb-bridge-url-1"; then opened=1; break; fi
      sleep 0.4
    done
  fi
  if [ "$opened" -ne 1 ]; then
    r4_skip_or_fail rosebuttonBridgeConnect "bridge URL/token fields absent after expanding Connect local bridge"
    return 0
  fi
  if ! ui_scroll_soft id:rb-bridge-url-1 "$out" down 6 >/dev/null 2>&1; then
    r4_skip_or_fail rosebuttonBridgeConnect "bridge URL field not visible"
    return 0
  fi
  url_val="$(r4_ui_text_by_id "$out" rb-bridge-url-1)"
  case "$url_val" in
    http://127.0.0.1:5190|http://localhost:5190) ;;
    *)
      ui_dismiss_ime
      if ! ui_set_text_retry id:rb-bridge-url-1 "http://127.0.0.1:5190" "$out" down 6 1 3; then
        record FAIL rosebuttonBridgeConnect "could not set bridge URL (was '${url_val:-empty}')"
        return 0
      fi
      ;;
  esac
  if ! ui_scroll_soft id:rb-bridge-token-2 "$out" down 4 >/dev/null 2>&1; then
    r4_skip_or_fail rosebuttonBridgeConnect "bridge token field not visible"
    return 0
  fi
  token_val="$(r4_ui_text_by_id "$out" rb-bridge-token-2)"
  if [ "$url_val" = "http://127.0.0.1:5190" ] && [ "$token_val" = "apk-loopback" ]; then prefill="yes"; fi
  if [ -z "$token_val" ]; then
    ui_dismiss_ime
    if ! ui_set_text_retry id:rb-bridge-token-2 "apk-loopback" "$out" down 4 1 3; then
      record FAIL rosebuttonBridgeConnect "could not set bridge token (empty field)"
      return 0
    fi
  fi
  if ! ui_scroll_soft "texteq:Connect" "$out" down 6 >/dev/null 2>&1; then
    r4_skip_or_fail rosebuttonBridgeConnect "Connect button absent"
    return 0
  fi
  if ! ui_tap_selector "texteq:Connect" "$out" down 6 >/dev/null 2>&1; then
    r4_skip_or_fail rosebuttonBridgeConnect "Connect button not tappable"
    return 0
  fi
  for t in 1 2 3 4 5 6 7 8 9 10 11 12; do
    sleep 0.55
    ui_dump_to "$out" || continue
    if validator uihas "$out" "Bridge unreachable at" "Bridge rejected the token" "Bridge connected, but" "Bridge URL is not a valid URL" "Enter the token the bridge printed" "bridge event stream failed" "bridge event stream did not open" "Bridge error:" "bridge was disposed" "Use http://127.0.0.1:" >/dev/null 2>&1; then
      outcome="err"; break
    fi
    if validator uihas "$out" "Bridge connected." >/dev/null 2>&1; then
      outcome="ok"; break
    fi
  done
  if [ "$outcome" = "ok" ]; then
    record PASS rosebuttonBridgeConnect "Bridge connected. observed after Connect (prefill=${prefill}; url=http://127.0.0.1:5190)"
  elif [ "$outcome" = "err" ]; then
    snippet="$(r4_ui_match_text "$out" 'Bridge unreachable|Bridge rejected|Bridge connected, but|Bridge error|Bridge URL|bridge event stream|Enter the token|bridge was disposed' | cut -c1-260)"
    record FAIL rosebuttonBridgeConnect "${snippet:-Connect reported an error}"
  else
    snippet="$(r4_ui_match_text "$out" 'Bridge [^"]*' | cut -c1-200)"
    record FAIL rosebuttonBridgeConnect "Bridge connected. not observed within ~12s; observed=${snippet:-none}"
  fi
  return 0
}

# 2. direction page: staged reference + free /images/edits dry-run via CDP (no PAID submit/POST).
r4_check_image_edit() {
  local expr="$R4_DIR/r4-image-edit-dryrun.js" out="$R4_DIR/r4-image-edit-dryrun.json"
  local skip_val reason ok_val staged_val ref_id ref_in_dry posts_before="" posts_after="" detail dry_snip
  if [ "${CDP_OK:-0}" -ne 1 ] || [ ! -f "${CDP_SCRIPT:-}" ]; then
    record SKIP directionImageEditDryRun "WebView CDP unavailable (CDP_OK=${CDP_OK:-0})"
    return 0
  fi
  if ! r4_open_direction; then
    record FAIL directionImageEditDryRun "direction page not reachable for image-edit dry-run"
    return 0
  fi
  cat > "$expr" <<'JS'
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const toggle = document.getElementById('gen-edit-toggle');
  const nativeObj = window.RosebuttonNative;
  const hasStage = !!(nativeObj && typeof nativeObj.openDesignStageReference === 'function');
  if (!toggle || !hasStage) {
    const missing = [];
    if (!toggle) missing.push('gen-edit-toggle');
    if (!hasStage) missing.push('openDesignStageReference');
    return { skip: true, reason: '0.3.0 APK: gen-edit-toggle/openDesignStageReference absent', missing };
  }
  const kind = document.getElementById('gen-kind');
  const model = document.getElementById('gen-model');
  const input = document.getElementById('gen-ref-file');
  const refList = document.getElementById('gen-ref-list');
  const dryBtn = document.getElementById('gen-dry-run');
  const dryHost = document.getElementById('gen-dryrun-output');
  if (!kind || !model || !input || !refList || !dryBtn || !dryHost) {
    return { skip: true, reason: '0.3.0 APK: image-edit controls absent' };
  }
  for (let i = 0; i < 25 && (!kind.options || kind.options.length === 0); i += 1) await sleep(200);
  for (let i = 0; i < 25 && (!model.options || model.options.length === 0); i += 1) await sleep(200);
  if (kind.value !== 'image') kind.value = 'image';
  kind.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(200);
  if (kind.value !== 'image') return { ok: false, error: 'gen-kind image option unavailable', kindValue: kind.value };
  const models = (window.__rosebuttonDirection && window.__rosebuttonDirection.state
    && window.__rosebuttonDirection.state.models && window.__rosebuttonDirection.state.models.models) || [];
  const cur = models.find((m) => m && m.id === model.value);
  const supportsEdit = (m) => !!(m && m.kind === 'image'
    && ((typeof m.maxInputImages === 'number' && m.maxInputImages > 0)
      || (Array.isArray(m.endpoints) && m.endpoints.some((e) => String(e).includes('/images/edits')))
      || (m.editExtraOptions && Object.keys(m.editExtraOptions).length > 0)));
  if (!supportsEdit(cur)) {
    const alt = models.find((m) => m && m.kind === 'image' && m.entitled !== false && supportsEdit(m));
    if (alt) {
      model.value = alt.id;
      model.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
    }
  }
  if (!model.value) {
    const opt = Array.from(model.options).find((o) => !o.disabled && o.value);
    if (opt) {
      model.value = opt.value;
      model.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(200);
    }
  }
  if (!toggle.checked) toggle.click();
  else toggle.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(200);
  if (!toggle.checked) {
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(150);
  }
  const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=';
  const raw = atob(pngB64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  const file = new File([bytes], 'r4-ref.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  let refText = '';
  let staged = false;
  for (let i = 0; i < 40; i += 1) {
    await sleep(200);
    refText = refList.innerText || refList.textContent || '';
    if (refList.querySelector('[data-role="reference"], [data-testid="gen-ref-item"], .staged-ref')
      || /ref_[A-Za-z0-9]+/.test(refText)) {
      staged = true;
      break;
    }
    const outEl = document.getElementById('gen-output');
    const outTxt = outEl ? (outEl.textContent || '') : '';
    if (/failed/i.test(outTxt)) break;
  }
  if (!staged) {
    const outEl = document.getElementById('gen-output');
    return {
      ok: false,
      staged: false,
      refText: refText.slice(0, 300),
      outputText: (outEl ? (outEl.textContent || '') : '').slice(0, 250)
    };
  }
  const prompt = document.getElementById('gen-prompt');
  if (prompt) {
    prompt.value = 'r4 edit dry-run probe';
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.dispatchEvent(new Event('change', { bubbles: true }));
  }
  await sleep(120);
  dryBtn.click();
  let dryRaw = '';
  let dryOk = false;
  for (let i = 0; i < 40; i += 1) {
    await sleep(200);
    dryRaw = dryHost.textContent || '';
    if (dryRaw.includes('/images/edits')) { dryOk = true; break; }
    if (/Dry run failed:/i.test(dryRaw)) break;
  }
  const refIdMatch = /ref_[A-Za-z0-9]+/.exec(refText);
  const refId = refIdMatch ? refIdMatch[0] : '';
  const refInDryText = Boolean((refId && dryRaw.includes(refId))
    || /"references"\s*:\s*\[\s*"[^"\]]+/.test(dryRaw)
    || /"uploads"\s*:\s*\[\s*"[^"\]]+/.test(dryRaw)
    || /"images"\s*:\s*\[\s*"[^"\]]+/.test(dryRaw));
  const outEl2 = document.getElementById('gen-output');
  return {
    ok: dryOk,
    staged: true,
    refId,
    refText: refText.slice(0, 400),
    dryText: dryRaw.slice(0, 500),
    dryRawHasRef: refInDryText,
    outputText: (outEl2 ? (outEl2.textContent || '') : '').slice(0, 200)
  };
})()
JS
  if [ -n "${FIXTURE_LOG_FILE:-}" ] && [ -f "${FIXTURE_LOG_FILE:-}" ]; then
    posts_before="$(grep -c '"method":"POST"' "$FIXTURE_LOG_FILE" 2>/dev/null || true)"
    [ -n "$posts_before" ] || posts_before="0"
  fi
  if ! r4_cdp_eval "$expr" "$out" 28000; then
    record FAIL directionImageEditDryRun "CDP evaluation failed: $(tail -n 2 "${out}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-240)"
    return 0
  fi
  skip_val="$(r4_json_field "$out" skip)"
  reason="$(r4_json_field "$out" reason)"
  if [ "$skip_val" = "true" ]; then
    r4_skip_or_fail directionImageEditDryRun "${reason:-gen-edit-toggle/openDesignStageReference absent}"
    return 0
  fi
  ok_val="$(r4_json_field "$out" ok)"
  staged_val="$(r4_json_field "$out" staged)"
  ref_id="$(r4_json_field "$out" refId)"
  ref_in_dry="$(r4_json_field "$out" dryRawHasRef)"
  if [ -n "$posts_before" ] && [ -f "${FIXTURE_LOG_FILE:-}" ]; then
    posts_after="$(grep -c '"method":"POST"' "$FIXTURE_LOG_FILE" 2>/dev/null || true)"
    [ -n "$posts_after" ] || posts_after="0"
  fi
  if [ "$ok_val" != "true" ] || [ "$staged_val" != "true" ]; then
    detail="$(r4_json_field "$out" refText) | $(r4_json_field "$out" dryText) | $(r4_json_field "$out" outputText) | $(r4_json_field "$out" error)"
    record FAIL directionImageEditDryRun "image edit dry-run failed: $(printf '%s' "$detail" | tr '\n' ' ' | cut -c1-320)"
    return 0
  fi
  if [ -n "$posts_before" ] && [ "$posts_after" != "$posts_before" ]; then
    record FAIL directionImageEditDryRun "dry-run issued POST request(s): fixture POST count ${posts_before}->${posts_after} (expected unchanged)"
    return 0
  fi
  if [ "$ref_in_dry" != "true" ]; then
    record FAIL directionImageEditDryRun "dry-run output lacks references payload (ref=${ref_id:-none}; dry=$(r4_json_field "$out" dryText | tr '\n' ' ' | cut -c1-180))"
    return 0
  fi
  dry_snip="$(r4_json_field "$out" dryText | tr '\n' ' ' | cut -c1-180)"
  record PASS directionImageEditDryRun "staged ref=${ref_id:-present} -> dry-run /images/edits with references; fixture POSTs ${posts_before:-n/a}->${posts_after:-n/a}; ${dry_snip}"
  return 0
}

# 3. direction page: run guarded self-improvement, verify history table + persistence across reload.
r4_check_self_improve() {
  local expr_run="$R4_DIR/r4-si-run.js" out_run="$R4_DIR/r4-si-run.json"
  local expr_reload="$R4_DIR/r4-si-reload.js" out_reload="$R4_DIR/r4-si-reload.json"
  local expr_state="$R4_DIR/r4-si-state.js" out_state="$R4_DIR/r4-si-state.json"
  local skip_val reason ok_val rows storage summary bridge_note entries top_after rtop_after
  local reloaded="false" rrows="0" rstorage="" rtext="" attempt stage engine_text
  if [ "${CDP_OK:-0}" -ne 1 ] || [ ! -f "${CDP_SCRIPT:-}" ]; then
    if r4_open_direction; then
      ui_scroll_soft "text:Self-improvement" "$DUMP" down 30 >/dev/null 2>&1 || true
      ui_dump_to "$DUMP" || true
      if ! r4_ui_has_id "$DUMP" "si-history" || ! r4_ui_has_id "$DUMP" "si-storage"; then
        r4_skip_or_fail directionSelfImproveHistory "si-history/si-storage absent"
      else
        record SKIP directionSelfImproveHistory "WebView CDP unavailable for self-improvement run/persistence"
      fi
    else
      record FAIL directionSelfImproveHistory "direction page not reachable (CDP unavailable)"
    fi
    return 0
  fi
  if ! r4_open_direction; then
    record FAIL directionSelfImproveHistory "direction page not reachable for self-improvement check"
    return 0
  fi
  cat > "$expr_run" <<'JS'
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hist = document.getElementById('si-history');
  const stor = document.getElementById('si-storage');
  if (!hist || !stor) return { skip: true, reason: '0.3.0 APK: si-history/si-storage absent' };
  const run = document.getElementById('si-run');
  if (!run) return { skip: true, reason: '0.3.0 APK: si-run absent' };
  const setVal = (id, v) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.value = v;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };
  setVal('si-rounds', '1');
  setVal('si-iterations', '4');
  let ready = false;
  for (let i = 0; i < 40; i += 1) {
    if (!run.disabled) { ready = true; break; }
    await sleep(200);
  }
  if (!ready) {
    return {
      ok: false,
      stage: 'engine',
      engineText: ((document.getElementById('si-engine') || {}).textContent || '').trim(),
      strategiesText: ((document.getElementById('si-strategies') || {}).textContent || '').trim().slice(0, 200)
    };
  }
  const summary = document.getElementById('si-summary');
  const rowText = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const rowsBefore = hist.querySelectorAll('table tbody tr').length;
  const topBefore = rowText(hist.querySelector('table tbody tr'));
  run.click();
  let summaryText = '';
  let histText = '';
  let storageText = '';
  let rows = 0;
  let topAfter = '';
  let saveFailed = false;
  let finished = false;
  for (let i = 0; i < 230; i += 1) {
    await sleep(200);
    summaryText = summary ? (summary.innerText || summary.textContent || '') : '';
    histText = hist.innerText || hist.textContent || '';
    storageText = (stor.textContent || '').trim();
    rows = hist.querySelectorAll('table tbody tr').length;
    topAfter = rowText(hist.querySelector('table tbody tr'));
    saveFailed = /history save failed/i.test(summaryText);
    if (summaryText.includes('Self-improvement failed closed') || saveFailed) { finished = true; break; }
    if (summaryText.includes('Self-improvement finished:') && rows >= 1 && topAfter && topAfter !== topBefore
      && /native|localStorage/.test(storageText)) {
      finished = true;
      break;
    }
  }
  const ok = !saveFailed && summaryText.includes('Self-improvement finished:')
    && rows >= 1 && Boolean(topAfter) && topAfter !== topBefore && /native|localStorage/.test(storageText);
  return {
    ok,
    finished,
    rows,
    rowsBefore,
    topAfter,
    saveFailed,
    summaryText: summaryText.slice(0, 260),
    histText: histText.slice(0, 300),
    storageText
  };
})()
JS
  if ! r4_cdp_eval "$expr_run" "$out_run" 58000; then
    record FAIL directionSelfImproveHistory "CDP self-improvement evaluation failed: $(tail -n 2 "${out_run}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-240)"
    return 0
  fi
  skip_val="$(r4_json_field "$out_run" skip)"
  reason="$(r4_json_field "$out_run" reason)"
  if [ "$skip_val" = "true" ]; then
    r4_skip_or_fail directionSelfImproveHistory "${reason:-si-history/si-storage absent}"
    return 0
  fi
  ok_val="$(r4_json_field "$out_run" ok)"
  rows="$(r4_json_field "$out_run" rows)"
  top_after="$(r4_json_field "$out_run" topAfter | tr '\n' ' ' | tr -s ' ' | cut -c1-200)"
  storage="$(r4_json_field "$out_run" storageText)"
  summary="$(r4_json_field "$out_run" summaryText | tr '\n' ' ' | cut -c1-200)"
  if [ "$ok_val" != "true" ]; then
    stage="$(r4_json_field "$out_run" stage)"
    engine_text="$(r4_json_field "$out_run" engineText | tr '\n' ' ' | cut -c1-120)"
    record FAIL directionSelfImproveHistory "self-improvement run failed: stage=${stage:-run} rows=${rows:-0} storage=${storage:-none} summary=${summary:-none}${engine_text:+ engine=$engine_text}"
    return 0
  fi
  bridge_note="GET /self-improve not checked"
  http_get_retry /self-improve "$R4_DIR/r4-self-improve.json"
  if [ "$HTTP_CODE" = "200" ]; then
    entries="$(grep -o '"candidate"' "$R4_DIR/r4-self-improve.json" 2>/dev/null | wc -l | tr -d ' ')"
    bridge_note="GET /self-improve HTTP 200 entries=${entries:-0}"
  else
    bridge_note="GET /self-improve HTTP ${HTTP_CODE}"
  fi
  cat > "$expr_reload" <<'JS'
(() => {
  window.__r4SelfImproveMarker = 'pre-reload';
  setTimeout(() => { location.reload(); }, 60);
  return { scheduled: true };
})()
JS
  if ! r4_cdp_eval "$expr_reload" "$out_reload" 6000; then
    record FAIL directionSelfImproveHistory "could not schedule direction reload: $(tail -n 2 "${out_reload}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
    return 0
  fi
  cat > "$expr_state" <<'JS'
(() => {
  const hist = document.getElementById('si-history');
  const stor = document.getElementById('si-storage');
  const summary = document.getElementById('si-summary');
  if (!hist || !stor) {
    return { reloaded: window.__r4SelfImproveMarker === undefined, missing: true, rows: 0, storageText: '' };
  }
  const topRow = hist.querySelector('table tbody tr');
  return {
    reloaded: window.__r4SelfImproveMarker === undefined,
    readyState: document.readyState,
    rows: hist.querySelectorAll('table tbody tr').length,
    topText: ((topRow && (topRow.innerText || topRow.textContent)) || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    storageText: (stor.textContent || '').trim(),
    historyText: (hist.innerText || hist.textContent || '').slice(0, 260),
    summaryText: ((summary && (summary.innerText || summary.textContent)) || '').slice(0, 160)
  };
})()
JS
  sleep 1.0
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if r4_cdp_eval "$expr_state" "$out_state" 8000; then
      reloaded="$(r4_json_field "$out_state" reloaded)"
      rrows="$(r4_json_field "$out_state" rows)"
      rtop_after="$(r4_json_field "$out_state" topText | tr '\n' ' ' | tr -s ' ' | cut -c1-200)"
      rstorage="$(r4_json_field "$out_state" storageText)"
      rtext="$(r4_json_field "$out_state" historyText | tr '\n' ' ' | cut -c1-120)"
      if [ "$reloaded" = "true" ] && printf '%s' "${rrows:-0}" | grep -Eq '^[0-9]+$' && [ "${rrows:-0}" -ge 1 ] \
        && printf '%s' "$rstorage" | grep -Eq 'native|localStorage' \
        && [ -n "$top_after" ] && [ "$rtop_after" = "$top_after" ]; then
        break
      fi
    fi
    sleep 0.8
  done
  if [ "$reloaded" != "true" ] || ! printf '%s' "${rrows:-0}" | grep -Eq '^[0-9]+$' || [ "${rrows:-0}" -lt 1 ] \
    || ! printf '%s' "$rstorage" | grep -Eq 'native|localStorage' \
    || [ -z "$top_after" ] || [ "$rtop_after" != "$top_after" ]; then
    record FAIL directionSelfImproveHistory "history not persisted across reload: reloaded=${reloaded} rows=${rrows:-0} storage=${rstorage:-none} top=${rtop_after:-none} expected_top=${top_after:-none} history=${rtext:-none}"
    return 0
  fi
  record PASS directionSelfImproveHistory "${summary:-Self-improvement finished} rows=${rows} (newest row persisted across reload) storage=${storage}; reloaded=true rows=${rrows} storage=${rstorage}; ${bridge_note}"
  return 0
}

# 4. direction page: replay calibration + rest.hex into /frame, read snapshot, apply -> source dualsense.
r4_check_dualsense() {
  local out="$DUMP" rect cx cy tries line expected ok count frame_err resp_text snap_ok snap_fail t spatial_ok grid_note="none"
  if ! r4_open_direction; then
    record FAIL directionDualsenseReplay "direction page not reachable for DualSense fixture replay"
    return 0
  fi
  if ! ui_scroll_to id:spatial-run-dualsense "$out" down 30 >/dev/null 2>&1; then
    if ! ui_scroll_to id:spatial-run-dualsense "$out" up 30 >/dev/null 2>&1; then
      r4_skip_or_fail directionDualsenseReplay "spatial-snapshot/spatial-run-dualsense absent"
      return 0
    fi
  fi
  rect=""
  if ! rect="$(ui_scroll_to id:spatial-snapshot "$out" up 10 2>/dev/null)"; then
    rect="$(ui_scroll_to id:spatial-snapshot "$out" down 10 2>/dev/null || true)"
  fi
  cx="$(printf '%s' "$rect" | awk '{print $1}')"
  cy="$(printf '%s' "$rect" | awk '{print $2}')"
  if printf '%s' "$cx" | grep -Eq '^[0-9]+$' && printf '%s' "$cy" | grep -Eq '^[0-9]+$' && [ "$cy" -lt 150 ]; then
    ui_page_up_fine
    sleep 0.25
    ui_dump_to "$out" || true
    rect="$(validator uirect "$out" id:spatial-snapshot strict 2>/dev/null || true)"
    cx="$(printf '%s' "$rect" | awk '{print $1}')"
    cy="$(printf '%s' "$rect" | awk '{print $2}')"
  fi
  if ! printf '%s' "$cx" | grep -Eq '^[0-9]+$' || ! printf '%s' "$cy" | grep -Eq '^[0-9]+$'; then
    record FAIL directionDualsenseReplay "spatial-snapshot button bounds not resolvable"
    return 0
  fi
  if ! r4_ensure_bridge_http; then
    record FAIL directionDualsenseReplay "bridge HTTP /health unreachable (HTTP ${HTTP_CODE:-000})"
    return 0
  fi
  head -n 1 "$REPO_ROOT/fixtures/calibration.hex" | tr -d '\r' > "$R4_DIR/r4-calibration.body"
  if [ ! -s "$R4_DIR/r4-calibration.body" ]; then
    record FAIL directionDualsenseReplay "fixtures/calibration.hex missing/empty"
    return 0
  fi
  http_post /calibration "$R4_DIR/r4-calibration.body" "$R4_DIR/r4-calibration-resp.json" "application/json"
  if [ "$HTTP_CODE" != "200" ] || ! grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$R4_DIR/r4-calibration-resp.json" 2>/dev/null; then
    resp_text="$(head -c 180 "$R4_DIR/r4-calibration-resp.json" 2>/dev/null | tr '\n' ' ')"
    record FAIL directionDualsenseReplay "POST /calibration HTTP ${HTTP_CODE} body=${resp_text:-empty}"
    return 0
  fi
  expected="$(grep -c . "$REPO_ROOT/fixtures/rest.hex" 2>/dev/null || true)"
  [ -n "$expected" ] || expected=0
  ok=1
  count=0
  frame_err=""
  while IFS= read -r line || [ -n "$line" ]; do
    line="$(printf '%s' "$line" | tr -d '\r\n[:space:]')"
    [ -z "$line" ] && continue
    printf '%s' "$line" > "$R4_DIR/r4-frame.body"
    http_post /frame "$R4_DIR/r4-frame.body" "$R4_DIR/r4-frame-resp.json" "application/json"
    if [ "$HTTP_CODE" != "200" ] || ! grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$R4_DIR/r4-frame-resp.json" 2>/dev/null; then
      ok=0
      resp_text="$(head -c 140 "$R4_DIR/r4-frame-resp.json" 2>/dev/null | tr '\n' ' ')"
      frame_err="report $((count + 1))/${expected}: HTTP ${HTTP_CODE} body=${resp_text:-empty}"
      break
    fi
    count=$((count + 1))
  done < "$REPO_ROOT/fixtures/rest.hex"
  if [ "$ok" -ne 1 ]; then
    record FAIL directionDualsenseReplay "POST /frame failed at ${frame_err}"
    return 0
  fi
  if [ "$count" -lt "$expected" ] || [ "$count" -lt 1 ]; then
    record FAIL directionDualsenseReplay "POST /frame only forwarded ${count}/${expected} fixture reports"
    return 0
  fi
  # Clear any pre-replay snapshot output/state (the gate posts /frame earlier, and L3's direction
  # init may already have loaded a snapshot) so the render below must come from this replay.
  if [ "${CDP_OK:-0}" -eq 1 ] && [ -f "${CDP_SCRIPT:-}" ]; then
    cat > "$R4_DIR/r4-spatial-reset.js" <<'JS'
(() => {
  try {
    if (window.__rosebuttonDirection && window.__rosebuttonDirection.state) {
      window.__rosebuttonDirection.state.snapshot = null;
    }
  } catch (e) {}
  const snapOut = document.getElementById('spatial-snapshot-output');
  if (snapOut) snapOut.textContent = '';
  const dirOut = document.getElementById('spatial-output');
  if (dirOut) dirOut.textContent = '';
  return { cleared: true };
})()
JS
    r4_cdp_eval "$R4_DIR/r4-spatial-reset.js" "$R4_DIR/r4-spatial-reset.json" 6000 >/dev/null 2>&1 || true
  elif validator uihas "$out" "DualSense spatial snapshot loaded" >/dev/null 2>&1; then
    # Without CDP, reload the direction page after replay so a stale rendered snapshot cannot
    # satisfy the poll below; init's ensureSnapshot reads the fresh replay frames.
    r4_open_direction || true
    ui_scroll_soft id:spatial-snapshot "$out" down 30 >/dev/null 2>&1 || true
    ui_dump_to "$out" || true
    rect="$(validator uirect "$out" id:spatial-snapshot soft 2>/dev/null || true)"
    cx="$(printf '%s' "$rect" | awk '{print $1}')"
    cy="$(printf '%s' "$rect" | awk '{print $2}')"
    if ! printf '%s' "$cx" | grep -Eq '^[0-9]+$' || ! printf '%s' "$cy" | grep -Eq '^[0-9]+$'; then
      record FAIL directionDualsenseReplay "spatial-snapshot button bounds not resolvable after reload"
      return 0
    fi
  fi
  # Tap immediately after replay so a freshness/staleness guard sees the newest frame.
  if ! rom_timeout 20 shell input tap "$cx" "$cy" >/dev/null 2>&1; then
    record FAIL directionDualsenseReplay "could not tap spatial-snapshot at ${cx},${cy}"
    return 0
  fi
  snap_ok=0
  snap_fail=0
  for t in 1 2 3 4 5 6 7 8 9 10; do
    sleep 0.45
    ui_dump_to "$out" || continue
    if validator uihas "$out" "DualSense spatial snapshot loaded" >/dev/null 2>&1; then snap_ok=1; break; fi
    if validator uihas "$out" "no DualSense frames yet" "snapshot failed:" "native spatial snapshot unavailable" >/dev/null 2>&1; then snap_fail=1; break; fi
  done
  if [ "$snap_ok" -ne 1 ]; then
    if ui_scroll_soft "text:DualSense spatial snapshot loaded" "$out" down 2 >/dev/null 2>&1; then
      snap_ok=1
    fi
  fi
  if [ "$snap_ok" -ne 1 ]; then
    resp_text="$(r4_ui_match_text "$out" 'no DualSense frames yet[^"]*|snapshot failed[^"]*|native spatial snapshot unavailable[^"]*|DualSense[^"]*' | cut -c1-200)"
    record FAIL directionDualsenseReplay "DualSense spatial snapshot not loaded after fixture replay (${resp_text:-no snapshot text}; fail_marker=${snap_fail})"
    return 0
  fi
  if ! ui_tap_selector_center id:spatial-run-dualsense "$out" down 12 >/dev/null 2>&1; then
    record FAIL directionDualsenseReplay "spatial-run-dualsense button not tappable"
    return 0
  fi
  spatial_ok=0
  for t in 1 2 3 4 5 6 7 8; do
    if ui_scroll_soft "text:spatial direction source: dualsense" "$out" down 3 >/dev/null 2>&1; then
      spatial_ok=1
      break
    fi
    if validator uihas "$out" "directionSpatial failed" "directionSpatial returned no spatial block" "spatial direction source: default" "spatial direction source: touch" >/dev/null 2>&1; then
      break
    fi
    sleep 0.4
  done
  if [ "$spatial_ok" -ne 1 ]; then
    resp_text="$(r4_ui_match_text "$out" 'spatial direction source: [^"]*|directionSpatial failed[^"]*' | cut -c1-200)"
    record FAIL directionDualsenseReplay "source dualsense not observed after Apply DualSense direction (${resp_text:-no spatial output})"
    return 0
  fi
  ui_dump_to "$out" || true
  if ! validator uihas "$out" "spatial direction source: dualsense" "focal x" "focal y" >/dev/null 2>&1; then
    resp_text="$(r4_ui_match_text "$out" 'spatial direction source: [^"]*|FOCAL [^"]*' | cut -c1-160)"
    record FAIL directionDualsenseReplay "dualsense output missing focal render (${resp_text:-none})"
    return 0
  fi
  if grep -Eq 'text="col [0-9]+ · row [0-9]+"' "$out" 2>/dev/null; then
    grid_note="$(grep -o 'text="col [0-9]* · row [0-9]*"' "$out" 2>/dev/null | head -n 1 | sed 's/^text="//; s/"$//')"
  elif validator uihas "$out" "grid" "crop" >/dev/null 2>&1; then
    grid_note="row rendered (no touch cell)"
  fi
  record PASS directionDualsenseReplay "replayed calibration+${count} /frame reports; DualSense spatial snapshot loaded; spatial direction source: dualsense with focal x/y rendered; grid=${grid_note}"
  return 0
}

# 5. studio tab: one mock generation, then Share tap -> chooser/resolver or honest E_SHARE/UI opened.
r4_check_share() {
  local out="$DUMP" step="prompt" resp_text="" confirm_ok=0 ready=0 gen_ok=0 t cf
  local od_base="" chooser=0 chooser_line="" ui_outcome="" ui_snippet="" resumed="" back_ok=0 back_try
  if ! tap_tab studio "OpenDesign Generate"; then
    record FAIL studioShareTap "studio tab not reachable"
    return 0
  fi
  if ! ui_wait_studio_ready "$out" 30; then
    if [ "${FIXTURE_OK:-0}" -ne 1 ] || [ -z "${OPENAI_URL:-}" ]; then
      record SKIP studioShareTap "mock provider fixtures unavailable (FIXTURE_OK=${FIXTURE_OK:-0})"
    else
      record FAIL studioShareTap "studio init did not settle (catalog/model/engine not ready)"
    fi
    return 0
  fi
  if [ "${FIXTURE_OK:-0}" -ne 1 ] || [ -z "${OPENAI_URL:-}" ] || [ ! -f "${FIXTURE_LOG_FILE:-/dev/null}" ]; then
    record SKIP studioShareTap "mock provider prerequisites unavailable (FIXTURE_OK=${FIXTURE_OK:-0} OPENAI_URL=${OPENAI_URL:-none})"
    return 0
  fi
  if ! ensure_reverse; then
    record SKIP studioShareTap "adb reverse for mock provider unavailable"
    return 0
  fi
  http_get_retry /settings "$R4_DIR/r4-settings-share.json"
  od_base="$("${NODE_BIN:-node}" -e '
const fs=require("fs");
try {
  const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  const b=j && j.openDesign && j.openDesign.baseUrl;
  if (b) process.stdout.write(String(b));
} catch {}
' "$R4_DIR/r4-settings-share.json" 2>/dev/null || true)"
  if [ "$HTTP_CODE" != "200" ] || [ "$od_base" != "$OPENAI_URL" ]; then
    record SKIP studioShareTap "mock provider not configured in settings (base=${od_base:-none} expected=${OPENAI_URL})"
    return 0
  fi
  if ui_set_text_retry id:gen-prompt "r4 share probe" "$out" down 14 1 3 \
    && ui_dump_to "$out" && validator uistarts "$out" gen-prompt "r4 share probe" >/dev/null 2>&1; then
    step="confirm"
    for cf in 1 2 3 4; do
      ui_dismiss_ime
      ui_tap_selector_center id:gen-confirm "$out" down 12 >/dev/null 2>&1 || true
      sleep 0.4
      ui_dump_to "$out" || true
      if validator uiattr "$out" gen-confirm checked true >/dev/null 2>&1 \
        || validator uiattr "$out" gen-generate enabled true >/dev/null 2>&1; then
        confirm_ok=1; break
      fi
      ui_tap_selector_center "text:Confirm paid generation" "$out" down 12 >/dev/null 2>&1 || true
      sleep 0.4
      ui_dump_to "$out" || true
      if validator uiattr "$out" gen-confirm checked true >/dev/null 2>&1 \
        || validator uiattr "$out" gen-generate enabled true >/dev/null 2>&1; then
        confirm_ok=1; break
      fi
      ui_page_up_fine
    done
    if [ "$confirm_ok" -eq 1 ]; then
      step="generate-enabled"
      for t in 1 2 3 4 5 6 7 8; do
        ui_dismiss_ime
        ui_dump_to "$out" || true
        if validator uiattr "$out" gen-generate enabled true >/dev/null 2>&1; then ready=1; break; fi
        sleep 0.5
      done
      if [ "$ready" -eq 1 ]; then
        step="generate-tap"
        if ui_tap_selector_center id:gen-generate "$out" down 8 >/dev/null 2>&1; then
          step="task-poll"
          if ui_poll_has "Task task_mock_r4 succeeded with 1 asset(s)." "$out" 16 0.8; then
            gen_ok=1
          else
            resp_text="$(r4_ui_match_text "$out" 'Generate failed[^"]*|submitted task[^"]*' | cut -c1-180)"
          fi
        fi
      fi
    fi
  fi
  if [ "$gen_ok" -ne 1 ]; then
    resp_text="${resp_text:-$(r4_ui_match_text "$out" 'Generate failed[^"]*|enter a prompt[^"]*|tick the paid[^"]*' | cut -c1-180)}"
    record FAIL studioShareTap "mock generation for share probe failed at step ${step} (${resp_text:-no error text})"
    return 0
  fi
  ui_scroll_soft "text:Task task_mock_r4 succeeded" "$out" down 4 >/dev/null 2>&1 || true
  ui_dump_to "$out" || true
  if ! ui_scroll_soft "texteq:Share" "$out" down 8 >/dev/null 2>&1; then
    r4_skip_or_fail studioShareTap "Share control absent after mock generation"
    return 0
  fi
  # Query the SEND targets once so a single-target guest (which auto-launches that target instead
  # of showing a chooser, e.g. com.android.bips/.ImagePrintActivity or
  # com.android.printspooler/.ui.PrintActivity on the bare ROM) is accepted. r13 proved the
  # guest's SEND resolver for the shared PNG is PrintActivity, which registers image/* rather
  # than image/png, so union several MIME queries plus the untyped SEND query.
  SHARE_TARGET_PKGS="$(for _m in image/png 'image/*' 'text/*' '*/*' ''; do
      if [ -n "$_m" ]; then
        rom_timeout 20 shell "cmd package query-activities -a android.intent.action.SEND -t '$_m' --brief 2>/dev/null"
      else
        rom_timeout 20 shell "cmd package query-activities -a android.intent.action.SEND --brief 2>/dev/null"
      fi
    done 2>/dev/null | tr -d '\r' | grep -oE '[A-Za-z0-9_.]+/\.[A-Za-z0-9_.$]+' | cut -d/ -f1 | sort -u | tr '\n' ' ' || true)"
  if ! ui_tap_selector_center "texteq:Share" "$out" down 8 >/dev/null 2>&1; then
    r4_skip_or_fail studioShareTap "Share control not tappable"
    return 0
  fi
  for t in 1 2 3 4 5 6 7; do
    sleep 0.75
    resumed="$(r4_resumed_line)"
    if printf '%s' "$resumed" | grep -Eqi 'ResolverActivity|ChooserActivity|IntentResolver|intentresolver'; then
      chooser=1; chooser_line="$resumed"; break
    fi
    for _share_pkg in ${SHARE_TARGET_PKGS:-}; do
      case "$_share_pkg" in
        dev.rosebutton.apk|android|com.android.intentresolver) continue ;;
      esac
      if printf '%s' "$resumed" | grep -q "${_share_pkg}/"; then
        chooser=1; chooser_line="$resumed (SEND target ${_share_pkg})"; break
      fi
    done
    if [ "$chooser" -ne 1 ] && [ -n "$resumed" ] \
      && ! printf '%s' "$resumed" | grep -q 'dev\.rosebutton\.apk' \
      && ! printf '%s' "$resumed" | grep -Eqi 'nexuslauncher|launcher3|com\.android\.systemui'; then
      # The bare ROM auto-launches its single image SEND handler (e.g.
      # com.android.printspooler/.ui.PrintActivity), which cmd package query-activities does
      # not enumerate; any external activity that took over from the app counts, and BACK
      # must still resume the app below.
      ext_act="$(printf '%s' "$resumed" | grep -oE '[A-Za-z0-9_.]+/\.[A-Za-z0-9_.$]+' | head -n 1)"
      if [ -n "$ext_act" ]; then
        chooser=1; chooser_line="$resumed (external activity ${ext_act})"
      fi
    fi
    [ "$chooser" -eq 1 ] && break
    if ! ui_dump_to "$out"; then continue; fi
    if validator uihas "$out" "Share media" "Complete action using" "No apps can perform this action" "Open with" >/dev/null 2>&1; then
      chooser=1; chooser_line="$resumed"; break
    fi
    if validator uihas "$out" "share intent opened" >/dev/null 2>&1; then
      ui_outcome="opened"; break
    fi
    if validator uihas "$out" "E_SHARE" "could not open share sheet" >/dev/null 2>&1; then
      ui_outcome="eshare"; break
    fi
    if validator uihas "$out" "export failed:" >/dev/null 2>&1; then
      ui_outcome="failed"; break
    fi
  done
  if [ "$chooser" -eq 1 ]; then
    for back_try in 1 2 3; do
      rom_timeout 20 shell input keyevent 4 >/dev/null 2>&1 || true
      sleep 0.8
      resumed="$(r4_resumed_line)"
      if printf '%s' "$resumed" | grep -q 'dev\.rosebutton\.apk'; then back_ok=1; break; fi
    done
    if [ "$back_ok" -eq 1 ]; then
      record PASS studioShareTap "share target/chooser started: $(printf '%s' "$chooser_line" | cut -c1-170); BACK resumed app"
    else
      record FAIL studioShareTap "chooser opened but app not resumed after BACK: $(printf '%s' "$resumed" | cut -c1-170)"
    fi
    return 0
  fi
  case "$ui_outcome" in
    opened)
      record PASS studioShareTap "UI reported share intent opened after Share tap (chooser-less guest accepted)"
      ;;
    eshare)
      ui_snippet="$(r4_ui_match_text "$out" 'export failed[^"]*|E_SHARE[^"]*' | cut -c1-200)"
      record PASS studioShareTap "UI reported E_SHARE honestly (chooser-less guest): ${ui_snippet:-E_SHARE}"
      ;;
    failed)
      ui_snippet="$(r4_ui_match_text "$out" 'export failed[^"]*|openDesignExportImage[^"]*' | cut -c1-200)"
      record FAIL studioShareTap "share export failed: ${ui_snippet:-export failed}"
      ;;
    *)
      resumed="${resumed:-$(r4_resumed_line)}"
      ui_snippet="$(r4_ui_match_text "$out" 'openDesignExportImage[^"]*|export failed[^"]*' | cut -c1-180)"
      record FAIL studioShareTap "no chooser/resolver and no share intent opened/E_SHARE within ~6s (resumed=$(printf '%s' "$resumed" | cut -c1-120); ui=${ui_snippet:-none})"
      ;;
  esac
  return 0
}

# 6. studio tab: catalog refresh + openDesign.model default override survives save+reload.
r4_check_catalog() {
  local out="$DUMP"
  local _cat_resumed=""
  # A share target/chooser from the previous check may still be in front; return to the app.
  _cat_resumed="$(r4_resumed_line)"
  if ! printf '%s' "$_cat_resumed" | grep -q 'dev\.rosebutton\.apk'; then
    rom_timeout 30 shell am start -W -n dev.rosebutton.apk/.MainActivity >/dev/null 2>&1 || true
    sleep 1.2
  fi
  local expr_arm="$R4_DIR/r4-cat-arm.js" out_arm="$R4_DIR/r4-cat-before.json"
  local expr_wait="$R4_DIR/r4-cat-wait.js" out_wait="$R4_DIR/r4-cat-after.json"
  local expr_reload="$R4_DIR/r4-studio-reload.js" out_reload="$R4_DIR/r4-studio-reload.json"
  local expr_state="$R4_DIR/r4-studio-state.js" out_state="$R4_DIR/r4-studio-state.json"
  local source_before version_before has_gen has_set has_save ready source_after version_after selected_after option_count
  local chosen save_err reloaded="false" selected_final="" set_model_final="" option_final="0" source_final="" loading_final="true" attempt
  if ! tap_tab studio "OpenDesign Generate"; then
    record FAIL studioCatalogRefreshDefaultModel "studio tab not reachable"
    return 0
  fi
  if ! ui_wait_studio_ready "$out" 30; then
    record FAIL studioCatalogRefreshDefaultModel "studio init did not settle (catalog/model/engine not ready)"
    return 0
  fi
  if ! r4_ui_has_id "$out" "catalog-refresh" || ! r4_ui_has_id "$out" "catalog-source" || ! r4_ui_has_id "$out" "catalog-version"; then
    r4_skip_or_fail studioCatalogRefreshDefaultModel "catalog-refresh/catalog-source/catalog-version absent"
    return 0
  fi
  if [ "${CDP_OK:-0}" -ne 1 ] || [ ! -f "${CDP_SCRIPT:-}" ]; then
    record SKIP studioCatalogRefreshDefaultModel "WebView CDP unavailable for catalog/default-model introspection"
    return 0
  fi
  source_before="$(r4_ui_text_by_id "$out" catalog-source)"
  version_before="$(r4_ui_text_by_id "$out" catalog-version)"
  cat > "$expr_arm" <<'JS'
(() => {
  const snap = () => {
    const src = document.getElementById('catalog-source');
    const ver = document.getElementById('catalog-version');
    const warn = document.getElementById('catalog-warning');
    const sel = document.getElementById('gen-model');
    const btn = document.getElementById('catalog-refresh');
    const opts = sel ? Array.from(sel.options).map((o) => ({ value: o.value, text: (o.textContent || '').trim(), disabled: !!o.disabled })) : [];
    return {
      sourceText: src ? (src.textContent || '').trim() : null,
      versionText: ver ? (ver.textContent || '').trim() : null,
      warningText: warn ? (warn.textContent || '').trim() : '',
      selected: sel ? sel.value : null,
      options: opts,
      optionCount: opts.length,
      refreshDisabled: btn ? !!btn.disabled : null,
      hasGenModel: !!sel,
      hasSetModel: !!document.getElementById('set-od-model'),
      hasSave: !!document.getElementById('set-save')
    };
  };
  window.__r4CatBefore = snap();
  return window.__r4CatBefore;
})()
JS
  if ! r4_cdp_eval "$expr_arm" "$out_arm" 8000; then
    record FAIL studioCatalogRefreshDefaultModel "CDP catalog pre-state failed: $(tail -n 2 "${out_arm}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
    return 0
  fi
  has_gen="$(r4_json_field "$out_arm" hasGenModel)"
  has_set="$(r4_json_field "$out_arm" hasSetModel)"
  has_save="$(r4_json_field "$out_arm" hasSave)"
  if [ "$has_gen" != "true" ] || [ "$has_set" != "true" ] || [ "$has_save" != "true" ]; then
    r4_skip_or_fail studioCatalogRefreshDefaultModel "gen-model/set-od-model/set-save controls absent"
    return 0
  fi
  if ! ui_tap_selector_center id:catalog-refresh "$out" up 6 >/dev/null 2>&1; then
    record FAIL studioCatalogRefreshDefaultModel "catalog-refresh button not tappable"
    return 0
  fi
  cat > "$expr_wait" <<'JS'
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const before = window.__r4CatBefore || null;
  const snap = () => {
    const src = document.getElementById('catalog-source');
    const ver = document.getElementById('catalog-version');
    const warn = document.getElementById('catalog-warning');
    const sel = document.getElementById('gen-model');
    const btn = document.getElementById('catalog-refresh');
    const opts = sel ? Array.from(sel.options).map((o) => ({ value: o.value, text: (o.textContent || '').trim(), disabled: !!o.disabled })) : [];
    return {
      sourceText: src ? (src.textContent || '').trim() : null,
      versionText: ver ? (ver.textContent || '').trim() : null,
      warningText: warn ? (warn.textContent || '').trim() : '',
      selected: sel ? sel.value : null,
      options: opts,
      optionCount: opts.length,
      refreshDisabled: btn ? !!btn.disabled : null,
      hasGenModel: !!sel,
      hasSetModel: !!document.getElementById('set-od-model'),
      hasSave: !!document.getElementById('set-save')
    };
  };
  const started = Date.now();
  let sawDisabled = false;
  for (let i = 0; i < 70; i += 1) {
    const s = snap();
    if (s.refreshDisabled === true) sawDisabled = true;
    const loading = !s.sourceText || /loading/i.test(s.sourceText);
    const changed = !before || s.sourceText !== before.sourceText || s.versionText !== before.versionText
      || s.warningText !== before.warningText || s.optionCount !== before.optionCount;
    const elapsed = Date.now() - started;
    if (!loading && s.optionCount > 0 && s.refreshDisabled === false
      && (changed || sawDisabled || elapsed >= 800)) {
      return Object.assign({ ready: true, changed, sawDisabled }, s);
    }
    await sleep(250);
  }
  return Object.assign({ ready: false, changed: false, sawDisabled }, snap());
})()
JS
  if ! r4_cdp_eval "$expr_wait" "$out_wait" 24000; then
    record FAIL studioCatalogRefreshDefaultModel "CDP catalog refresh wait failed: $(tail -n 2 "${out_wait}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
    return 0
  fi
  ready="$(r4_json_field "$out_wait" ready)"
  source_after="$(r4_json_field "$out_wait" sourceText)"
  version_after="$(r4_json_field "$out_wait" versionText)"
  selected_after="$(r4_json_field "$out_wait" selected)"
  option_count="$(r4_json_field "$out_wait" optionCount)"
  if [ "$ready" != "true" ] || ! printf '%s' "${option_count:-0}" | grep -Eq '^[0-9]+$' || [ "${option_count:-0}" -lt 1 ]; then
    record FAIL studioCatalogRefreshDefaultModel "catalog refresh did not settle: ready=${ready:-false} source=${source_after:-none} options=${option_count:-0}"
    return 0
  fi
  chosen="$("${NODE_BIN:-node}" -e '
const fs=require("fs");
try {
  const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
  if (!j || !Array.isArray(j.options)) process.exit(0);
  const enabled=j.options.filter((o) => o && typeof o.value === "string" && o.value && !o.disabled);
  const pick=enabled.find((o) => o.value !== j.selected) || enabled[0];
  if (pick) process.stdout.write(String(pick.value));
} catch {}
' "$out_wait" 2>/dev/null || true)"
  if [ -z "$chosen" ]; then
    record FAIL studioCatalogRefreshDefaultModel "no enabled gen-model options after refresh (source=${source_after:-none}, selected=${selected_after:-none})"
    return 0
  fi
  if ! ui_set_text_retry id:set-od-model "$chosen" "$out" down 42 1 3; then
    record FAIL studioCatalogRefreshDefaultModel "could not set set-od-model to ${chosen}"
    return 0
  fi
  ui_dismiss_ime
  if ! ui_dump_to "$out" || ! validator uistarts "$out" set-od-model "$chosen" >/dev/null 2>&1; then
    record FAIL studioCatalogRefreshDefaultModel "set-od-model field did not accept ${chosen}"
    return 0
  fi
  if ! ui_tap_selector_center id:set-save "$out" down 10 >/dev/null 2>&1; then
    record FAIL studioCatalogRefreshDefaultModel "set-save button not tappable"
    return 0
  fi
  if ! ui_poll_has "settings saved (write-only secrets cleared from the form)" "$out" 12 1; then
    save_err="$(r4_ui_match_text "$out" 'saveSettings failed[^"]*|saving settings[^"]*' | cut -c1-180)"
    record FAIL studioCatalogRefreshDefaultModel "settings save did not confirm (${save_err:-no status text})"
    return 0
  fi
  cat > "$expr_reload" <<'JS'
(() => {
  window.__r4StudioReloadMarker = Date.now();
  setTimeout(() => { location.reload(); }, 80);
  return { scheduled: true };
})()
JS
  if ! r4_cdp_eval "$expr_reload" "$out_reload" 6000; then
    record FAIL studioCatalogRefreshDefaultModel "could not schedule studio reload: $(tail -n 2 "${out_reload}.err" 2>/dev/null | tr '\n' ' ' | cut -c1-200)"
    return 0
  fi
  cat > "$expr_state" <<'JS'
(() => {
  const sel = document.getElementById('gen-model');
  const src = document.getElementById('catalog-source');
  const setModel = document.getElementById('set-od-model');
  return {
    reloaded: window.__r4StudioReloadMarker === undefined,
    readyState: document.readyState,
    selected: sel ? sel.value : null,
    setModel: setModel ? String(setModel.value || '').trim() : null,
    optionCount: sel ? sel.options.length : 0,
    sourceText: src ? (src.textContent || '').trim() : null,
    loading: src ? /loading/i.test(src.textContent || '') : true
  };
})()
JS
  sleep 1.0
  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18; do
    if r4_cdp_eval "$expr_state" "$out_state" 8000; then
      reloaded="$(r4_json_field "$out_state" reloaded)"
      selected_final="$(r4_json_field "$out_state" selected)"
      set_model_final="$(r4_json_field "$out_state" setModel)"
      option_final="$(r4_json_field "$out_state" optionCount)"
      source_final="$(r4_json_field "$out_state" sourceText)"
      loading_final="$(r4_json_field "$out_state" loading)"
      if [ "$reloaded" = "true" ] && printf '%s' "${option_final:-0}" | grep -Eq '^[0-9]+$' \
        && [ "${option_final:-0}" -gt 0 ] && [ "$loading_final" = "false" ] && [ -n "$selected_final" ] \
        && [ "$set_model_final" = "$chosen" ]; then
        # One confirmation read lets init's post-catalog applySettingsModelSelection settle.
        sleep 0.4
        if r4_cdp_eval "$expr_state" "$out_state" 8000; then
          reloaded="$(r4_json_field "$out_state" reloaded)"
          selected_final="$(r4_json_field "$out_state" selected)"
          set_model_final="$(r4_json_field "$out_state" setModel)"
          option_final="$(r4_json_field "$out_state" optionCount)"
          source_final="$(r4_json_field "$out_state" sourceText)"
          loading_final="$(r4_json_field "$out_state" loading)"
        fi
        break
      fi
    fi
    sleep 0.7
  done
  if [ "$reloaded" != "true" ] || ! printf '%s' "${option_final:-0}" | grep -Eq '^[0-9]+$' \
    || [ "${option_final:-0}" -lt 1 ] || [ "$loading_final" = "true" ] || [ "$set_model_final" != "$chosen" ]; then
    record FAIL studioCatalogRefreshDefaultModel "studio did not settle after reload: reloaded=${reloaded} options=${option_final:-0} source=${source_final:-none} set-od-model=${set_model_final:-none}"
    return 0
  fi
  if [ "$selected_final" = "$chosen" ]; then
    record PASS studioCatalogRefreshDefaultModel "catalog refresh ${source_before:-?}->${source_after:-?} (version ${version_before:-?}->${version_after:-?}; options=${option_count}); set openDesign.model=${chosen}, saved, reloaded; gen-model=${selected_final} matches"
  else
    record FAIL studioCatalogRefreshDefaultModel "default model override not honored after save+reload: expected ${chosen}, gen-model=${selected_final:-none} (source=${source_final:-none}, options=${option_final:-0})"
  fi
  return 0
}

if [ "${ROUND2_MODE:-unknown}" != "round2" ]; then
  for _r4_id in $ROUND4_UI_CHECK_IDS; do
    record SKIP "$_r4_id" "base APK: round-4 interaction surfaces absent"
  done
elif [ "${UI_OK:-0}" -ne 1 ] || [ "${HEALTH_OK:-0}" -ne 1 ]; then
  for _r4_id in $ROUND4_UI_CHECK_IDS; do
    record SKIP "$_r4_id" "UI/bridge unavailable for round-4 interaction checks"
  done
else
  R4_DIR="$WORK_DIR/r4"
  mkdir -p "$R4_DIR" 2>/dev/null || true
  DUMP="${DUMP:-$WORK_DIR/ui-live.xml}"
  r4_init_viewport
  r4_check_rosebutton
  r4_check_image_edit
  r4_check_self_improve
  r4_check_dualsense
  r4_check_share
  r4_check_catalog
fi

# Refresh the copied host-fixture request log so share/generate requests from these checks are
# included in the evidence snapshot.
if [ -n "${FIXTURE_LOG_FILE:-}" ] && [ -f "${FIXTURE_LOG_FILE:-}" ] && [ -n "${FIXTURE_LOG_EVIDENCE:-}" ]; then
  cp -f "$FIXTURE_LOG_FILE" "$FIXTURE_LOG_EVIDENCE" 2>/dev/null || true
fi

:
