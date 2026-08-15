const $ = (s) => document.querySelector(s);
const TOP = "S",
  BOTTOM = "I";
const equalTemperament = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const noteName = (midi) =>
  ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"][midi % 12] +
  (Math.floor(midi / 12) - 1);
function defaultTubes() {
  const out = [];
  let midi = 81;
  for (let i = 1; i <= 12; i++) {
    const freq = equalTemperament(midi - i + 1);
    out.push({
      row: TOP,
      tube: i,
      freq,
      minFreq: freq * Math.pow(2, -35 / 1200),
      maxFreq: freq * Math.pow(2, 35 / 1200),
      note: noteName(midi - i + 1),
    });
  }
  midi = 80;
  for (let i = 1; i <= 11; i++) {
    const freq = equalTemperament(midi - i + 1);
    out.push({
      row: BOTTOM,
      tube: i,
      freq,
      minFreq: freq * Math.pow(2, -35 / 1200),
      maxFreq: freq * Math.pow(2, 35 / 1200),
      note: noteName(midi - i + 1),
    });
  }
  return out;
}
function normalizeTubes(saved) {
  const base = defaultTubes();
  if (!Array.isArray(saved)) return base;
  return base.map((fallback) => {
    const value = saved.find(
      (tube) => tube.row === fallback.row && Number(tube.tube) === fallback.tube,
    );
    if (!value) return fallback;
    const center = Number(value.freq) || fallback.freq;
    const minFreq =
      Number(value.minFreq) || center * Math.pow(2, -35 / 1200);
    const maxFreq =
      Number(value.maxFreq) || center * Math.pow(2, 35 / 1200);
    return {
      ...fallback,
      ...value,
      freq: Math.sqrt(Math.min(minFreq, maxFreq) * Math.max(minFreq, maxFreq)),
      minFreq: Math.min(minFreq, maxFreq),
      maxFreq: Math.max(minFreq, maxFreq),
    };
  });
}
let tubes = normalizeTubes(
  JSON.parse(localStorage.getItem("zampona-calibration") || "null"),
);
let ctx,
  analyser,
  stream,
  source,
  raf,
  currentFreq = 0,
  rawFreq = 0,
  currentRms = 0,
  recording = false,
  paused = false,
  sequence = [],
  active = null,
  silenceAt = 0,
  lastPhraseAt = 0,
  playRun = 0,
  frequencyHistory = [],
  candidateKey = "",
  candidateSince = 0,
  confirmedMatch = null,
  missingSince = 0,
  rangeCapture = null;
function saveTubes() {
  localStorage.setItem("zampona-calibration", JSON.stringify(tubes));
}
function nearest(freq) {
  if (!freq) return null;
  let best = null;
  for (const t of tubes) {
    const min = Number(t.minFreq) || t.freq;
    const max = Number(t.maxFreq) || t.freq;
    const cents = 1200 * Math.log2(freq / t.freq);
    const boundaryCents =
      freq < min
        ? Math.abs(1200 * Math.log2(freq / min))
        : freq > max
          ? Math.abs(1200 * Math.log2(freq / max))
          : 0;
    const centerDistance = Math.abs(cents);
    const score = boundaryCents * 10 + centerDistance;
    if (!best || score < best.score)
      best = { ...t, cents, boundaryCents, score };
  }
  const margin = { fast: 85, balanced: 60, precise: 38 }[
    $("#responseSpeed").value
  ];
  return best && best.boundaryCents <= margin ? best : null;
}
async function activateMic() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    ctx = new (window.AudioContext || webkitAudioContext)();
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);
    $("#mic").textContent = "✓ Micrófono activo";
    $("#mic").disabled = true;
    $("#record").disabled = false;
    $("#status").textContent =
      "Listo. Toca una nota sostenida y observa la detección.";
    loop();
  } catch (e) {
    $("#status").textContent =
      "No se pudo activar el micrófono. Revisa el permiso del navegador y usa HTTPS.";
  }
}
function autoCorrelate(buf, sampleRate) {
  let size = buf.length,
    rms = 0;
  for (let i = 0; i < size; i++) rms += buf[i] * buf[i];
  rms = Math.sqrt(rms / size);
  currentRms = rms;
  if (rms < Number($("#sensitivity").value)) return -1;
  let r1 = 0,
    r2 = size - 1,
    threshold = 0.2;
  for (let i = 0; i < size / 2; i++)
    if (Math.abs(buf[i]) < threshold) {
      r1 = i;
      break;
    }
  for (let i = 1; i < size / 2; i++)
    if (Math.abs(buf[size - i]) < threshold) {
      r2 = size - i;
      break;
    }
  buf = buf.slice(r1, r2);
  size = buf.length;
  const c = new Array(size).fill(0);
  for (let i = 0; i < size; i++)
    for (let j = 0; j < size - i; j++) c[i] += buf[j] * buf[j + i];
  let d = 0;
  while (d + 1 < size && c[d] > c[d + 1]) d++;
  let max = -1,
    pos = -1;
  for (let i = d; i < size; i++)
    if (c[i] > max) {
      max = c[i];
      pos = i;
    }
  if (pos <= 0) return -1;
  const x1 = c[pos - 1] || c[pos],
    x2 = c[pos],
    x3 = c[pos + 1] || c[pos],
    a = (x1 + x3 - 2 * x2) / 2,
    b = (x3 - x1) / 2;
  return sampleRate / (a ? pos - b / (2 * a) : pos);
}
function detectPitchYin(buf, sampleRate) {
  let rms = 0;
  for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
  currentRms = Math.sqrt(rms / buf.length);
  if (currentRms < Number($("#sensitivity").value)) return -1;
  const calibratedMin = Math.min(...tubes.map((tube) => tube.minFreq || tube.freq));
  const calibratedMax = Math.max(...tubes.map((tube) => tube.maxFreq || tube.freq));
  const minHz = Math.max(120, calibratedMin * 0.72);
  const maxHz = Math.min(2200, calibratedMax * 1.35);
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(Math.floor(sampleRate / minHz), Math.floor(buf.length / 2));
  const difference = new Float32Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = 0; i < buf.length - lag; i++) {
      const delta = buf[i] - buf[i + lag];
      sum += delta * delta;
    }
    difference[lag] = sum;
  }
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    running += difference[lag];
    difference[lag] = running ? (difference[lag] * lag) / running : 1;
  }
  let bestLag = -1, bestValue = 1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const normalized = difference[lag];
    if (normalized < bestValue) { bestValue = normalized; bestLag = lag; }
    if (normalized < 0.2) {
      while (
        lag + 1 <= maxLag &&
        difference[lag + 1] < difference[lag]
      ) lag++;
      bestLag = lag;
      bestValue = difference[lag];
      break;
    }
  }
  if (bestLag < 0 || bestValue > 0.42) return -1;
  const left = difference[bestLag - 1] || difference[bestLag];
  const center = difference[bestLag];
  const right = difference[bestLag + 1] || difference[bestLag];
  const denominator = 2 * (2 * center - right - left);
  const refinedLag = denominator ? bestLag + (right - left) / denominator : bestLag;
  return sampleRate / refinedLag;
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function stabilizedMatch(match, now) {
  const timing = {
    fast: { confirm: 28, release: 32 },
    balanced: { confirm: 50, release: 55 },
    precise: { confirm: 85, release: 90 },
  }[$("#responseSpeed").value];
  if (!match) {
    candidateKey = "";
    if (!missingSince) missingSince = now;
    if (now - missingSince >= timing.release) confirmedMatch = null;
    return confirmedMatch;
  }
  missingSince = 0;
  const key = match.row + match.tube;
  if (confirmedMatch && confirmedMatch.row + confirmedMatch.tube === key) {
    confirmedMatch = match; candidateKey = key; candidateSince = now;
    return confirmedMatch;
  }
  if (candidateKey !== key) {
    candidateKey = key; candidateSince = now;
    return confirmedMatch;
  }
  if (now - candidateSince >= timing.confirm) confirmedMatch = match;
  return confirmedMatch;
}
function updateRangeCapture(now) {
  if (!rangeCapture) return;
  const target = rangeCapture.tube;
  if (rawFreq && Math.abs(1200 * Math.log2(rawFreq / target.freq)) < 420)
    rangeCapture.samples.push(rawFreq);
  const remaining = Math.max(0, Math.ceil((rangeCapture.endsAt - now) / 1000));
  $("#captureRange").textContent = `Capturando… ${remaining}s`;
  if (now < rangeCapture.endsAt) return;
  const samples = rangeCapture.samples.sort((a, b) => a - b);
  rangeCapture = null;
  $("#captureRange").disabled = false;
  $("#captureRange").textContent = "Capturar rango · débil a fuerte";
  if (samples.length < 8) {
    $("#calStatus").textContent = "No hubo suficientes lecturas. Acerca el micrófono, baja un poco la sensibilidad y repite.";
    return;
  }
  const low = samples[Math.floor(samples.length * 0.1)];
  const high = samples[Math.floor(samples.length * 0.9)];
  const padding = Math.pow(2, 10 / 1200);
  $("#calMinFrequency").value = (low / padding).toFixed(1);
  $("#calMaxFrequency").value = (high * padding).toFixed(1);
  $("#calStatus").textContent = "✓ Rango capturado. Revísalo y pulsa Guardar este tubo.";
}
function loop() {
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  const f = detectPitchYin(buf, ctx.sampleRate);
  rawFreq = f > 0 && f < 3000 ? f : 0;
  if (rawFreq) {
    frequencyHistory.push(rawFreq);
    if (frequencyHistory.length > 3) frequencyHistory.shift();
    currentFreq = median(frequencyHistory);
  } else {
    frequencyHistory = [];
    currentFreq = 0;
  }
  const now = performance.now();
  const match = stabilizedMatch(nearest(currentFreq), now);
  updateRangeCapture(now);
  updateMonitor(match);
  if (recording && !paused) processRecording(match);
  raf = requestAnimationFrame(loop);
}
function updateMonitor(m) {
  $("#meterFill").style.width = Math.min(100, currentRms * 900) + "%";
  $("#frequency").textContent = currentFreq
    ? currentFreq.toFixed(1) + " Hz"
    : "0.0 Hz";
  $("#calFrequency").textContent = currentFreq
    ? currentFreq.toFixed(1) + " Hz"
    : "—";
  if (m) {
    $("#detected").textContent = m.row + m.tube;
    $("#note").textContent = m.note;
    $("#deviation").textContent =
      m.boundaryCents === 0
        ? "Dentro del rango"
        : (m.cents >= 0 ? "+" : "") + m.cents.toFixed(0) + " cents";
  } else {
    $("#detected").textContent = "—";
    $("#note").textContent = "Sin nota";
    $("#deviation").textContent = "—";
  }
}
function processRecording(m) {
  const now = performance.now();
  const silenceLimit = { fast: 38, balanced: 65, precise: 100 }[
    $("#responseSpeed").value
  ];
  if (m) {
    silenceAt = 0;
    if (!active || active.row !== m.row || active.tube !== m.tube) {
      finishActive(now);
      active = {
        row: m.row,
        tube: m.tube,
        start: now,
        last: now,
        note: m.note,
      };
    } else active.last = now;
    $("#liveDuration").textContent =
      ((now - active.start) / 1000).toFixed(1) + " s";
  } else if (active) {
    if (!silenceAt) silenceAt = now;
    if (now - silenceAt > silenceLimit) finishActive(now);
  } else {
    if (!lastPhraseAt) lastPhraseAt = now;
    if (
      now - lastPhraseAt > 1200 &&
      sequence.length &&
      sequence.at(-1).type !== "separator"
    ) {
      sequence.push({ type: "separator" });
      lastPhraseAt = now;
      render();
    }
  }
}
function quantize(ms) {
  if ($("#durationMode").value === "fixed")
    return Number($("#fixedDuration").value);
  const beat = 60000 / Number($("#bpm").value || 90),
    raw = ms / beat,
    values = [0.5, 1, 1.5, 2, 3, 4, 6, 8];
  return values.reduce((a, b) =>
    Math.abs(b - raw) < Math.abs(a - raw) ? b : a,
  );
}
function finishActive(now = performance.now()) {
  if (!active) return;
  const ms = Math.max(60, (active.last || now) - active.start);
  sequence.push({
    type: "note",
    row: active.row,
    tube: active.tube,
    duration: quantize(ms),
    note: active.note,
  });
  active = null;
  silenceAt = 0;
  lastPhraseAt = now;
  render();
}
function token(e) {
  if (e.type === "separator") return "/";
  return e.row + e.tube + (Number(e.duration) !== 1 ? ":" + e.duration : "");
}
function render() {
  const host = $("#sequence");
  host.replaceChildren();
  if (!sequence.length) {
    host.innerHTML = '<p class="empty">La secuencia aparecerá aquí.</p>';
  } else
    sequence.forEach((e) => {
      const el = document.createElement(
        e.type === "separator" ? "span" : "button",
      );
      el.className = e.type === "separator" ? "separator" : "event";
      if (e.type === "separator") el.textContent = "/";
      else {
        el.type = "button";
        el.innerHTML = `${e.row}${e.tube}${e.duration !== 1 ? `<small>×${e.duration}</small>` : ""}`;
        el.onclick = () => {
          const v = prompt(`Duración de ${e.row}${e.tube}`, e.duration);
          if (v && Number(v) > 0) {
            e.duration = Number(v);
            render();
          }
        };
      }
      host.append(el);
    });
  $("#manual").value = sequence.map(token).join(" ");
  localStorage.setItem("zampona-draft", JSON.stringify(sequence));
}
function parseManual() {
  const parsed = [];
  for (const raw of $("#manual").value.trim().split(/\s+/)) {
    if (raw === "/" || raw === "|") {
      if (parsed.length && parsed.at(-1).type !== "separator")
        parsed.push({ type: "separator" });
      continue;
    }
    const m = raw.match(/^([SI])(\d{1,2})(?::(\d+(?:\.\d+)?))?$/i);
    if (!m) throw new Error("Formato inválido: " + raw);
    parsed.push({
      type: "note",
      row: m[1].toUpperCase(),
      tube: Number(m[2]),
      duration: m[3] ? Number(m[3]) : 1,
    });
  }
  if (parsed.at(-1)?.type === "separator") parsed.pop();
  sequence = parsed;
  render();
}
function selectedTube() {
  return tubes.find(
    (t) =>
      t.row === $("#calRow").value && t.tube === Number($("#calTube").value),
  );
}
function syncSelectedFrequency() {
  const t = selectedTube();
  $("#calMinFrequency").value = t ? t.minFreq.toFixed(1) : "";
  $("#calMaxFrequency").value = t ? t.maxFreq.toFixed(1) : "";
}
function validFrequency(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 50 && n <= 3000 ? n : null;
}
function populateCalibration() {
  const sel = $("#calTube"),
    row = $("#calRow").value,
    max = row === TOP ? 12 : 11,
    old = sel.value;
  sel.replaceChildren();
  for (let i = 1; i <= max; i++) sel.add(new Option(i, i));
  if (Number(old) <= max) sel.value = old;
  syncSelectedFrequency();
  const rows = tubes.map((t) => {
    const item = document.createElement("label");
    item.className = "cal-tube-row";
    item.innerHTML = `<b>${t.row}${t.tube}</b><span>${t.note}</span><input data-bound="min" type="number" min="50" max="3000" step="0.1" inputmode="decimal" value="${t.minFreq.toFixed(1)}" aria-label="Frecuencia mínima de ${t.row}${t.tube}"><input data-bound="max" type="number" min="50" max="3000" step="0.1" inputmode="decimal" value="${t.maxFreq.toFixed(1)}" aria-label="Frecuencia máxima de ${t.row}${t.tube}">`;
    item.querySelectorAll("input").forEach((input) => {
      input.dataset.row = t.row;
      input.dataset.tube = t.tube;
    });
    item.querySelector("b").onclick = () => {
      $("#calRow").value = t.row;
      populateCalibration();
      $("#calTube").value = String(t.tube);
      syncSelectedFrequency();
    };
    return item;
  });
  $("#calList").replaceChildren(...rows);
}
function storeTubeRange(t, minValue, maxValue) {
  const minFreq = validFrequency(minValue);
  const maxFreq = validFrequency(maxValue);
  if (!t || minFreq === null || maxFreq === null || minFreq >= maxFreq)
    return false;
  t.minFreq = minFreq;
  t.maxFreq = maxFreq;
  t.freq = Math.sqrt(minFreq * maxFreq);
  t.note = noteName(Math.round(69 + 12 * Math.log2(t.freq / 440)));
  return true;
}
async function playDraft() {
  playRun++;
  const id = playRun;
  if (!ctx) ctx = new (window.AudioContext || webkitAudioContext)();
  for (const e of sequence) {
    if (id !== playRun) return;
    if (e.type === "separator") {
      await wait(300);
      continue;
    }
    const t = tubes.find((x) => x.row === e.row && x.tube === e.tube);
    if (!t) continue;
    beep(
      t.freq,
      Math.max(0.12, e.duration * (60 / Number($("#bpm").value || 90)) * 0.85),
    );
    await wait(e.duration * (60000 / Number($("#bpm").value || 90)));
  }
}
function beep(freq, dur) {
  const o = ctx.createOscillator(),
    g = ctx.createGain();
  o.type = "sine";
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.001, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.02);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + dur + 0.03);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
$("#mic").onclick = activateMic;
$("#durationMode").onchange = (e) =>
  ($("#fixedWrap").hidden = e.target.value !== "fixed");
$("#sensitivity").oninput = (e) =>
  ($("#sensitivityValue").textContent = Number(e.target.value).toFixed(3));
$("#record").onclick = () => {
  recording = true;
  paused = false;
  $("#record").classList.add("is-recording");
  $("#record").disabled = true;
  $("#pause").disabled = false;
  $("#stop").disabled = false;
  $("#recordState").textContent = "Grabando";
};
$("#pause").onclick = () => {
  paused = !paused;
  finishActive();
  $("#pause").textContent = paused ? "▶ Continuar" : "Ⅱ Pausar";
  $("#recordState").textContent = paused ? "Pausado" : "Grabando";
};
$("#stop").onclick = () => {
  finishActive();
  recording = false;
  paused = false;
  $("#record").disabled = false;
  $("#record").classList.remove("is-recording");
  $("#pause").disabled = true;
  $("#stop").disabled = true;
  $("#recordState").textContent = "Detenido";
};
$("#undo").onclick = () => {
  sequence.pop();
  render();
};
$("#phrase").onclick = () => {
  if (sequence.length && sequence.at(-1).type !== "separator")
    sequence.push({ type: "separator" });
  render();
};
$("#clear").onclick = () => {
  sequence = [];
  render();
};
$("#apply").onclick = () => {
  try {
    parseManual();
    $("#copyStatus").textContent = "Correcciones aplicadas.";
  } catch (e) {
    $("#copyStatus").textContent = e.message;
  }
};
$("#copy").onclick = async () => {
  await navigator.clipboard.writeText($("#manual").value);
  $("#copyStatus").textContent = "✓ Secuencia copiada.";
};
$("#download").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([$("#manual").value], { type: "text/plain" }),
  );
  a.download = "secuencia-zampona.txt";
  a.click();
  URL.revokeObjectURL(a.href);
};
$("#play").onclick = () => {
  try {
    parseManual();
    playDraft();
  } catch (e) {
    $("#copyStatus").textContent = e.message;
  }
};
$("#demo").onclick = () => {
  sequence = [
    { type: "note", row: "S", tube: 8, duration: 2 },
    { type: "note", row: "I", tube: 9, duration: 1 },
    { type: "note", row: "S", tube: 8, duration: 0.5 },
    { type: "separator" },
    { type: "note", row: "I", tube: 7, duration: 1.5 },
  ];
  render();
};
$("#calibrate").onclick = () => {
  $("#calibration").showModal();
  populateCalibration();
};
$("#calRow").onchange = populateCalibration;
$("#calTube").onchange = syncSelectedFrequency;
$("#captureRange").onclick = () => {
  if (!analyser) {
    $("#calStatus").textContent =
      "Primero cierra esta ventana, activa el micrófono y vuelve a calibrar.";
    return;
  }
  const tube = selectedTube();
  rangeCapture = {
    tube,
    samples: [],
    endsAt: performance.now() + 4000,
  };
  $("#captureRange").disabled = true;
  $("#calStatus").textContent =
    `Sopla el tubo ${tube.row}${tube.tube}: empieza débil y aumenta gradualmente la fuerza.`;
};
$("#saveCalibration").onclick = () => {
  if (
    !storeTubeRange(
      selectedTube(),
      $("#calMinFrequency").value,
      $("#calMaxFrequency").value,
    )
  ) {
    $("#calStatus").textContent =
      "Escribe un mínimo y un máximo válidos; el mínimo debe ser menor.";
    return;
  }
  saveTubes();
  populateCalibration();
  $("#calStatus").textContent = "✓ Frecuencia guardada.";
};
$("#saveAllCalibration").onclick = () => {
  const rows = [...$("#calList").querySelectorAll(".cal-tube-row")];
  const ranges = rows.map((row) => {
    const min = row.querySelector('[data-bound="min"]');
    const max = row.querySelector('[data-bound="max"]');
    return {
      tube: tubes.find(
        (tube) =>
          tube.row === min.dataset.row &&
          tube.tube === Number(min.dataset.tube),
      ),
      min: validFrequency(min.value),
      max: validFrequency(max.value),
    };
  });
  const valid = ranges.every(
    (range) =>
      range.tube &&
      range.min !== null &&
      range.max !== null &&
      range.min < range.max,
  );
  if (!valid) {
    $("#calStatus").textContent =
      "Revisa los rangos: todos deben ser válidos y el mínimo menor al máximo.";
    return;
  }
  ranges.forEach((range) =>
    storeTubeRange(range.tube, range.min, range.max),
  );
  saveTubes();
  populateCalibration();
  $("#calStatus").textContent = "✓ Se guardaron todos los tubos.";
};
$("#resetSelectedCalibration").onclick = () => {
  const current = selectedTube();
  const base = defaultTubes().find(
    (tube) => tube.row === current.row && tube.tube === current.tube,
  );
  Object.assign(current, base);
  saveTubes();
  populateCalibration();
  $("#calStatus").textContent = "Se restableció el tubo seleccionado.";
};
$("#resetCalibration").onclick = () => {
  if (!confirm("¿Restablecer las frecuencias de los 23 tubos?")) return;
  tubes = defaultTubes();
  saveTubes();
  populateCalibration();
  $("#calStatus").textContent = "Se restableció toda la afinación.";
};
$("#theme").onclick = () => {
  const dark = document.documentElement.dataset.theme === "dark";
  document.documentElement.dataset.theme = dark ? "light" : "dark";
  $("#theme").textContent = dark ? "☾" : "☀";
};
$("#responseSpeed").value =
  localStorage.getItem("zampona-response-speed") || "fast";
$("#responseSpeed").onchange = (event) => {
  localStorage.setItem("zampona-response-speed", event.target.value);
  candidateKey = "";
  confirmedMatch = null;
};
sequence = JSON.parse(localStorage.getItem("zampona-draft") || "[]");
populateCalibration();
render();
