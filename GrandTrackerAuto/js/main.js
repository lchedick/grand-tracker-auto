/* GTA • Grand Tracker Auto — painel (CEP + Node) */
(function () {
  "use strict";
  var cep = window.__adobe_cep__;
  var req = window.require || (window.cep_node && window.cep_node.require);
  var cp = req("child_process"), fs = req("fs"), os = req("os"), path = req("path"), https = req("https");
  var IS_WIN = os.platform() === "win32";
  var IS_MAC = os.platform() === "darwin";
  var proc = (typeof process !== "undefined" && process.env) ? process : req("process");

  var $ = function (id) { return document.getElementById(id); };
  var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };

  // icones em SVG (js/icons.js): <i class="ico" data-i="Nome"> recebe o desenho; a cor vem do CSS
  var ICONS = window.GTA_ICONS || {};
  function icon(name, cls) { return '<i class="ico' + (cls ? " " + cls : "") + '" data-i="' + name + '">' + (ICONS[name] || "") + "</i>"; }
  function setIcon(el, name) { el.dataset.i = name; el.innerHTML = ICONS[name] || ""; }
  each(document.querySelectorAll("[data-i]"), function (el) { setIcon(el, el.dataset.i); });

  // ------------------------------------------------------------ utilidades
  function extDir() {
    var p = decodeURI(cep.getSystemPath("extension")).replace(/^file:\/{2,3}/, "");
    if (IS_WIN) p = p.replace(/\//g, "\\");
    else if (p[0] !== "/") p = "/" + p;
    return p;
  }
  var EXT = extDir();
  var INFO = { version: "0.0.0", repo: "lchedick/grand-tracker-auto", author: "Lucas Chedick", name: "Grand Tracker Auto" };
  try { INFO = Object.assign(INFO, JSON.parse(fs.readFileSync(path.join(EXT, "version.json"), "utf8"))); } catch (e) {}
  $("footer").textContent = INFO.name + " | v" + INFO.version + " | Desenvolvido por " + INFO.author;
  $("aboutVer").textContent = "v" + INFO.version;

  function evalES(script) {
    return new Promise(function (resolve) { cep.evalScript(script, resolve); });
  }
  async function host(call) {
    var raw = await evalES(call);
    var res;
    try { res = JSON.parse(raw); } catch (e) { throw new Error("Resposta inesperada do Premiere: " + raw); }
    if (res && res.error) throw new Error(res.error);
    return res;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function showMission(what, time, extra) {
    $("status").className = "";
    $("status").innerHTML = '<div class="mission"><div class="mt">Missão cumprida!</div>' +
      '<div class="ms">' + esc(what) + " em <b>" + esc(time) + "</b>" +
      (extra ? ' · <span style="color:var(--warn)">' + esc(extra) + "</span>" : "") + "</div></div>";
  }
  function setStatus(msg, cls, big) {
    $("status").innerHTML = esc(msg || "").replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
    $("status").className = (cls || "") + (big ? " big" : "");
  }
  function addLog(s) { var l = $("log"); l.textContent += s; if (l.textContent.length > 20000) l.textContent = l.textContent.slice(-15000); l.scrollTop = l.scrollHeight; }
  function fmtTime(s) {
    s = Math.max(0, Math.round(s));
    if (s < 60) return s + "s";
    var m = Math.floor(s / 60), r = s % 60;
    return m + "min" + (r ? " " + (r < 10 ? "0" : "") + r + "s" : "");
  }
  function play(name, force) {
    if (!force && !$("optSounds").checked) return;
    try {
      var a = new Audio("assets/sounds/" + name);
      a.volume = Math.max(0, Math.min(1, Number($("vol").value) / 100));
      a.play().catch(function () {});
    } catch (e) {}
  }
  function openURL(url) {
    try {
      if (IS_WIN) cp.spawn("cmd", ["/c", "start", "", url], { windowsHide: true, detached: true, stdio: "ignore" }).unref();
      else cp.spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } catch (e) {}
  }
  function copyText(text) {
    var ta = document.createElement("textarea");
    ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    var ok = false;
    try { ok = document.execCommand("copy"); } catch (e) {}
    document.body.removeChild(ta);
    if (!ok && navigator.clipboard) { try { navigator.clipboard.writeText(text); ok = true; } catch (e) {} }
    return ok;
  }
  // roda um comando e devolve stdout (rejeita com stderr)
  function exec(cmd, args, opts) {
    return new Promise(function (resolve, reject) {
      var p, out = "", err = "";
      try { p = cp.spawn(cmd, args, Object.assign({ windowsHide: true }, opts || {})); } catch (e) { return reject(e); }
      p.stdout.on("data", function (b) { out += b; });
      p.stderr.on("data", function (b) { err += b; });
      p.on("error", reject);
      p.on("close", function (c) { c === 0 ? resolve(out) : reject(new Error(err.trim().split("\n").pop() || ("código " + c))); });
    });
  }
  var PY_ENV = Object.assign({}, proc.env, { PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" });

  // ------------------------------------------------------------ preferencias
  function load(k, d) { try { var v = localStorage.getItem("gta_" + k); return v === null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem("gta_" + k, v); } catch (e) {} }
  var DEF = { modo: "rosto", dz_rosto: "0", dz_operador: "0", sv: "5", pos: "0", fill: "1",
              qual: "normal", proxy: "1", sounds: "1", autoupd: "1", vol: "100", notify: "1", ui: "1", fgonly: "1", soundmode: "queue",
              zoom: "100", vert: "0", alt: "0", facealways: "0", markers: "1" };
  var PREF_KEYS = ["modo", "dz_rosto", "dz_operador", "sv", "pos", "fill", "qual", "proxy", "sounds", "autoupd", "vol", "notify", "ui",
                   "fgonly", "soundmode", "zoom", "vert", "alt", "facealways", "markers"];
  var QUAL_HINT = {
    rapida: "Analisa 5 quadros por segundo. Cerca de 1,4× mais rápida. Boa para quando o assunto se mexe pouco.",
    normal: "Analisa 10 quadros por segundo. O equilíbrio para o dia a dia.",
    precisa: "Analisa 15 quadros por segundo em imagem maior. Cerca de 2,3× mais lenta. Para plano aberto ou assunto pequeno na tela."
  };
  var modo, qual;

  function setSeg(id, v) { each($(id).querySelectorAll("button"), function (b) { b.classList.toggle("on", b.dataset.v === v); }); }
  function setModo(m) { modo = m; save("modo", m); setSeg("modo", m); $("dz").value = load("dz_" + m, DEF["dz_" + m]); refresh(); }
  function setUiScale(v) {
    save("ui", v); setSeg("uiScale", v);
    document.documentElement.style.zoom = v;
    fitActions();
  }
  // botoes Trackear / Limpar um embaixo do outro quando o painel estiver estreito
  function fitActions() {
    var z = Number(load("ui", "1")) || 1;
    var narrow = window.innerWidth / z - 24 < 270;
    each(document.querySelectorAll(".actions"), function (a) { a.classList.toggle("stack", narrow); });
  }
  window.addEventListener("resize", fitActions);
  var soundMode = "queue";
  function setSoundMode(v) { soundMode = v; save("soundmode", v); setSeg("soundMode", v); }
  function setQual(q) { qual = q; save("qual", q); setSeg("qual", q); $("qualHint").textContent = QUAL_HINT[q]; }

  function paintRange(el) { el.style.setProperty("--p", ((el.value - el.min) / (el.max - el.min) * 100) + "%"); }
  // barra azul parte do centro e cresce só para o lado da bolinha
  function paintCenter(el) {
    var v = Number(el.value), min = Number(el.min), max = Number(el.max);
    var mid = (0 - min) / (max - min) * 100, at = (v - min) / (max - min) * 100;
    var a = Math.min(mid, at), b = Math.max(mid, at);
    el.style.setProperty("--track", "linear-gradient(to right, #4a4a4a " + a + "%, var(--accent) " + a + "%, var(--accent) " + b + "%, #4a4a4a " + b + "%)");
  }
  function posLabel(v) { v = Number(v); return v === 0 ? "Centro" : v < 0 ? "← " + (-v) + "%" : v + "% →"; }
  function altLabel(v) { v = Number(v); return v === 0 ? "Centro" : v > 0 ? "↑ " + v + "%" : "↓ " + (-v) + "%"; }
  function refresh() {
    paintRange($("dz")); paintRange($("sv")); paintCenter($("pos")); paintRange($("zoom")); paintCenter($("alt"));
    save("zoom", $("zoom").value); save("vert", $("vert").checked ? "1" : "0"); save("alt", $("alt").value);
    save("facealways", $("optFaceAlways").checked ? "1" : "0"); save("markers", $("optMarkers").checked ? "1" : "0");
    $("altField").hidden = !$("vert").checked;
    $("altv").textContent = altLabel($("alt").value);
    $("zoom").disabled = !$("fill").checked;
    zoomLabel();
    $("dzv").textContent = $("dz").value + "%";
    $("svv").textContent = (Number($("sv").value) / 10).toFixed(1);
    $("posv").textContent = posLabel($("pos").value);
    save("dz_" + modo, $("dz").value); save("sv", $("sv").value); save("pos", $("pos").value);
    save("fill", $("fill").checked ? "1" : "0"); save("py", $("py").value.trim());
    save("proxy", $("optProxy").checked ? "1" : "0"); save("sounds", $("optSounds").checked ? "1" : "0");
    save("autoupd", $("optAutoUpd").checked ? "1" : "0");
    paintRange($("vol")); $("volv").textContent = $("vol").value + "%"; save("vol", $("vol").value);
    save("notify", $("optNotify").checked ? "1" : "0");
    save("fgonly", $("optFgOnly").checked ? "1" : "0");
    var dzt = $("dz").value + "%", svt = (Number($("sv").value) / 10).toFixed(1), pst = posLabel($("pos").value);
    var extra = (Number($("zoom").value) > 100 && $("fill").checked ? " · Zoom " + $("zoom").value + "%" : "") + ($("vert").checked ? " · Altura" : "");
    $("moreSum").textContent = "Zona " + dzt + " · Suav. " + svt + " · " + pst + extra;
  }
  function applyPrefs() {
    $("sv").value = load("sv", DEF.sv);
    $("pos").value = load("pos", DEF.pos);
    $("fill").checked = load("fill", DEF.fill) === "1";
    $("py").value = load("py", defaultPy());
    $("optProxy").checked = load("proxy", DEF.proxy) === "1";
    $("optSounds").checked = load("sounds", DEF.sounds) === "1";
    $("optAutoUpd").checked = load("autoupd", DEF.autoupd) === "1";
    $("vol").value = load("vol", DEF.vol);
    $("optNotify").checked = load("notify", DEF.notify) === "1";
    $("optFgOnly").checked = load("fgonly", DEF.fgonly) === "1";
    $("zoom").value = load("zoom", DEF.zoom);
    $("vert").checked = load("vert", DEF.vert) === "1";
    $("alt").value = load("alt", DEF.alt);
    $("optFaceAlways").checked = load("facealways", DEF.facealways) === "1";
    $("optMarkers").checked = load("markers", DEF.markers) === "1";
    setQual(load("qual", DEF.qual));
    setSoundMode(load("soundmode", DEF.soundmode));
    setUiScale(load("ui", DEF.ui));
    setModo(load("modo", DEF.modo));
  }
  $("modo").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b && !busy) setModo(b.dataset.v); });
  $("qual").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) setQual(b.dataset.v); });
  $("soundMode").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) setSoundMode(b.dataset.v); });
  $("uiScale").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b) setUiScale(b.dataset.v); });
  // lembra quais secoes recolhiveis estavam abertas
  ["moreOpts", "foldPy", "foldSup"].forEach(function (id) {
    $(id).open = load("open_" + id, "0") === "1";
    $(id).addEventListener("toggle", function () { save("open_" + id, $(id).open ? "1" : "0"); });
  });
  ["dz", "sv", "pos", "fill", "py", "optProxy", "optSounds", "optAutoUpd", "vol", "optNotify", "optFgOnly",
   "zoom", "vert", "alt", "optFaceAlways", "optMarkers"].forEach(function (id) {
    $(id).addEventListener("input", refresh); $(id).addEventListener("change", refresh);
  });
  $("pos").addEventListener("dblclick", function () { $("pos").value = 0; refresh(); });
  $("alt").addEventListener("dblclick", function () { $("alt").value = 0; refresh(); });
  $("zoom").addEventListener("dblclick", function () { $("zoom").value = 100; refresh(); });
  ["zoom", "vert", "fill"].forEach(function (id) { $(id).addEventListener("change", function () { pollSel(true); }); });
  $("playOk").addEventListener("click", function () { play("Alert_OK.mp3", true); });
  $("playFail").addEventListener("click", function () { play("Alert_FAIL.mp3", true); });
  var busy = false;
  applyPrefs();

  // ------------------------------------------------------------ configuracoes (pop-up)
  function openConfig() { $("config").classList.add("show"); }
  function closeConfig() { $("config").classList.remove("show"); }
  $("openConfig").addEventListener("click", openConfig);
  $("closeConfig").addEventListener("click", closeConfig);
  $("config").addEventListener("mousedown", function (e) { if (e.target === $("config")) closeConfig(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") { closeConfig(); closeNotes(); if (tw) closeTargetModal(); } });
  $("ghLink").addEventListener("click", function () { openURL("https://github.com/" + INFO.repo); });

  $("testPy").addEventListener("click", async function () {
    var r = $("pyResult"), py = pyCmd();
    r.className = "result"; r.textContent = "Testando…"; $("testPy").disabled = true;
    try {
      var out = await exec(py.cmd, py.args.concat(["-c",
        "import sys, cv2, numpy; print(sys.version.split()[0], cv2.__version__, numpy.__version__)"]), { env: PY_ENV });
      var v = out.trim().split(/\s+/);
      r.className = "result ok";
      r.textContent = "✓ Tudo certo · Python " + v[0] + " · OpenCV " + v[1] + " · NumPy " + v[2];
    } catch (e) {
      r.className = "result err";
      if (/ENOENT|não é reconhecido|not recognized/i.test(e.message + (e.code || "")))
        r.textContent = "✗ Python não encontrado com \"" + $("py").value + "\". Tente \"python\" ou instale o Python.";
      else if (/No module named/i.test(e.message))
        r.textContent = "✗ O Python funciona, mas faltam bibliotecas. Rode o instalador de novo.";
      else r.textContent = "✗ " + e.message;
    }
    $("testPy").disabled = false;
  });

  $("resetDefaults").addEventListener("click", function () {
    PREF_KEYS.forEach(function (k) { save(k, DEF[k]); });
    applyPrefs();
    $("supportResult").className = "result ok";
    $("supportResult").textContent = "✓ Padrões restaurados (o comando do Python foi mantido).";
  });

  var lastQueueSummary = "";
  $("copyDiag").addEventListener("click", async function () {
    var pv = "?";
    try { var hi = await host("gta_info()"); pv = hi.version + (hi.build ? " (" + hi.build + ")" : ""); } catch (e) {}
    var text = [
      "Grand Tracker Auto v" + INFO.version,
      "Premiere: " + pv + " | Sistema: " + os.platform() + " " + os.release(),
      "Python: " + $("py").value + " | " + ($("pyResult").textContent || "(não testado)"),
      "Ajustes: estilo=" + modo + " zona=" + $("dz").value + "% suav=" + (Number($("sv").value) / 10) +
        " posição=" + $("pos").value + "% qualidade=" + qual + " preencher=" + $("fill").checked + " proxy=" + $("optProxy").checked +
        " zoom=" + $("zoom").value + "% altura=" + ($("vert").checked ? $("alt").value + "%" : "não") +
        " rostos=" + ($("optFaceAlways").checked ? "sempre" : "dúvida") + " marcadores=" + $("optMarkers").checked,
      "", "Última fila:", lastQueueSummary || "(nenhuma)",
      "", "Reinício (últimas linhas):", (function () {
        try { return fs.readFileSync(path.join(os.tmpdir(), "GrandTrackerAuto_restart.log"), "utf8").trim().split(/\r?\n/).slice(-8).join("\n"); }
        catch (e) { return "(sem registro)"; }
      })(),
      "", "Log:", $("log").textContent.slice(-6000) || "(vazio)"
    ].join("\n");
    var ok = copyText(text);
    $("supportResult").className = "result " + (ok ? "ok" : "err");
    $("supportResult").textContent = ok ? "✓ Diagnóstico copiado. Cole na conversa quando precisar de ajuda." : "✗ Não consegui copiar. Abra \"Ver log\" e copie de lá.";
  });

  // ------------------------------------------------------------ selecao atual (dicas ao vivo)
  // Le os clipes selecionados de tempos em tempos para mostrar o limite de nitidez do zoom
  // e o alvo salvo do video selecionado.
  var selInfo = null, selBusy = false;
  async function pollSel(force) {
    if (selBusy || busy) return;
    if (!force && (document.hidden || $("targetModal").classList.contains("show"))) return;
    selBusy = true;
    try { selInfo = await host("gta_getSelectedClips()"); } catch (e) { selInfo = null; }
    selBusy = false;
    zoomLabel(); targetChip();
  }
  function firstClip(sel) {
    if (!sel || !sel.clips) return null;
    for (var i = 0; i < sel.clips.length; i++) if (!sel.clips[i].skip) return sel.clips[i];
    return null;
  }
  // Escala de "preencher", limite sem perda e sobra de imagem para um clipe
  function geom(sel, c, zoomPct) {
    if (!c || !c.srcW || !c.srcH) return null;
    var fill = Math.max(sel.seqW / c.srcW, sel.seqH / c.srcH);
    var s = fill * zoomPct / 100;
    var cw = Math.min(c.srcW, sel.seqW / s), ch = Math.min(c.srcH, sel.seqH / s);
    return { fill: fill, s: s, maxZoom: 1 / fill, slackX: c.srcW - cw, slackY: c.srcH - ch };
  }
  function zoomLabel() {
    var z = Number($("zoom").value), v = $("zoomv"), hint = $("zoomHint"), ah = $("altHint");
    var c = firstClip(selInfo), g = geom(selInfo, c, z);
    v.classList.remove("warn");
    var txt = z + "%";
    var base = "Aproxima a imagem para sobrar espaço para a câmera andar. Vídeo 4K numa sequência 1080p aguenta até 200% sem perder nitidez.";
    ah.textContent = "Acima do centro deixa espaço para a cabeça. Duplo clique volta ao centro.";
    if (!$("fill").checked) {
      hint.textContent = "Com \"Ajustar escala\" desligado, o GTA usa a escala que o clipe já tem.";
    } else if (g) {
      if (g.s <= 1.0001) txt += " · sem perda";
      else if (z > 100) { txt += " · perde nitidez"; v.classList.add("warn"); }
      if (g.slackX < 1 && (!$("vert").checked || g.slackY < 1))
        hint.textContent = "Sem espaço para a câmera andar neste formato: aumente o zoom.";
      else if (g.maxZoom > 1.01)
        hint.textContent = "Neste clipe dá para ir até " + Math.floor(g.maxZoom * 100 / 5) * 5 + "% sem perder nitidez.";
      else hint.textContent = "Este clipe já é ampliado para preencher a sequência; mais zoom perde nitidez.";
      if ($("vert").checked && g.slackY < 1) ah.textContent = "Sem sobra em cima e embaixo neste formato: aumente o zoom para seguir na altura.";
    } else hint.textContent = base;
    v.textContent = txt;
  }
  window.addEventListener("focus", function () { pollSel(); });
  setInterval(function () { if ($("moreOpts").open || !$("targetChip").hidden || document.hasFocus()) pollSel(); }, 4000);

  // ------------------------------------------------------------ alvo e areas para ignorar
  // Guardado por video de origem (vale para todos os cortes da mesma pregacao).
  // "So para este clipe" guarda por clipe e tem prioridade.
  // { t: segundos no arquivo, box: [x,y,w,h] normalizado ou null, thumb: dataURL, zones: [[x,y,w,h]...] }
  function tKeyVideo(p) { return "alvo_v_" + String(p || "").toLowerCase(); }
  function tKeyClip(p, node) { return "alvo_c_" + node + "|" + String(p || "").toLowerCase(); }
  function readJSON(k) { try { var v = load(k, ""); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
  function targetFor(c) {
    if (!c) return null;
    var t = readJSON(tKeyClip(c.path, c.nodeId));
    if (t) { t.scope = "clip"; return t; }
    t = readJSON(tKeyVideo(c.path));
    if (t) t.scope = "video";
    return t;
  }
  function removeTarget(c, scope) {
    try { localStorage.removeItem("gta_" + (scope === "clip" ? tKeyClip(c.path, c.nodeId) : tKeyVideo(c.path))); } catch (e) {}
  }
  function targetDesc(t) {
    var parts = [];
    if (t.box) parts.push("Alvo salvo");
    if (t.zones && t.zones.length) parts.push(t.zones.length + (t.zones.length === 1 ? " área ignorada" : " áreas ignoradas"));
    return parts.join(" · ") + (t.scope === "clip" ? " (só este clipe)" : "");
  }
  function targetChip() {
    var c = firstClip(selInfo), t = targetFor(c);
    $("targetChip").hidden = !t;
    if (t) {
      $("targetThumb").hidden = !t.thumb;
      if (t.thumb) $("targetThumb").src = t.thumb;
      $("targetTxt").textContent = targetDesc(t);
      $("targetHint").textContent = "Vale para todos os cortes deste vídeo" + (t.scope === "clip" ? " (este clipe tem um alvo próprio)." : ".");
    } else {
      $("targetHint").textContent = c ? "Este vídeo não tem alvo: o GTA segue a pessoa principal sozinho." :
        "Sem alvo escolhido, o GTA segue a pessoa principal sozinho.";
    }
  }
  $("targetClear").addEventListener("click", function () {
    var c = firstClip(selInfo), t = targetFor(c);
    if (!t) return;
    removeTarget(c, t.scope);
    targetChip();
  });

  // estado da janela "Escolher alvo"
  var tw = null;
  function fileURL(p) { return "file:///" + p.replace(/\\/g, "/").replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:"); }
  function runSnapshot(video, at, outFile, thumb) {
    return new Promise(function (resolve, reject) {
      var py = pyCmd();
      var args = py.args.concat([path.join(EXT, "engine", "rastreador.py"), "--snapshot", "--video", video,
        "--at", String(at), "--out", outFile, "--thumb", thumb]);
      addLog("> " + py.cmd + " " + args.join(" ") + "\n");
      var p, errBuf = "";
      try { p = cp.spawn(py.cmd, args, { windowsHide: true, env: PY_ENV }); }
      catch (e) { return reject(new Error("Não consegui iniciar o Python (" + py.cmd + ").")); }
      p.stderr.on("data", function (b) { errBuf += String(b); });
      p.on("error", function () { reject(new Error("Python não encontrado (" + py.cmd + "). Use \"Testar Python\" nas Configurações.")); });
      p.on("close", function (code) {
        if (code === 0) return resolve();
        var m = /ERRO: (.*)/.exec(errBuf);
        addLog(errBuf);
        reject(new Error(m ? m[1].trim() : "Não consegui ler o quadro (código " + code + ")."));
      });
    });
  }
  $("pickTarget").addEventListener("click", async function () {
    if (busy) return;
    var b = $("pickTarget");
    setStatus("");
    var sel;
    try { sel = await host("gta_getSelectedClips()"); } catch (e) { setStatus(e.message, "err"); return; }
    var clips = sel.clips.filter(function (c) { return !c.skip; });
    if (!clips.length) { setStatus("Selecione um clipe de vídeo na timeline.", "err"); return; }
    // o clipe embaixo da agulha (ou o primeiro selecionado)
    var c = clips.filter(function (k) { return sel.playhead >= k.start && sel.playhead < k.end; })[0];
    var note = "";
    if (!c) { c = clips[0]; note = "A agulha não estava em cima do clipe: usei o meio dele. "; }
    var rel = c === clips[0] && note ? (c.end - c.start) / 2 : sel.playhead - c.start;
    var at = c.inPoint + rel;
    var video = c.path;
    if ($("optProxy").checked && c.proxyPath && fs.existsSync(c.proxyPath)) video = c.proxyPath;
    var stamp = Date.now();
    var outFile = path.join(os.tmpdir(), "gta_quadro_" + stamp + ".json");
    var thumb = path.join(os.tmpdir(), "gta_quadro_" + stamp + ".jpg");
    b.disabled = true; setStatus("Lendo o quadro…");
    try {
      await runSnapshot(video, at, outFile, thumb);
      var data = JSON.parse(fs.readFileSync(outFile, "utf8"));
      try { fs.unlinkSync(outFile); } catch (e) {}
      setStatus("");
      var old = targetFor(c);
      tw = { sel: sel, clip: c, at: at, data: data, thumbFile: thumb, chosen: -1,
             zones: old && old.zones ? old.zones.slice() : [], mode: "alvo", note: note, old: old };
      openTargetModal();
    } catch (e) {
      setStatus(e.message, "err");
    }
    b.disabled = false;
  });
  function setTMode(m) {
    tw.mode = m; setSeg("tMode", m);
    $("tStage").classList.toggle("drawing", m === "ignorar");
    $("tModeHint").textContent = m === "alvo" ?
      "Clique na pessoa que o GTA deve seguir." :
      "Arraste para marcar uma área. Quem estiver dentro dela nunca vira alvo (tecladista, telão, intérprete…).";
  }
  function pct(v) { return (v * 100).toFixed(3) + "%"; }
  function drawTargetLayer() {
    var L = $("tLayer"), html = "";
    tw.data.people.forEach(function (p, i) {
      var bx = p.box;
      html += '<div class="pbox' + (i === tw.chosen ? " sel" : "") + '" data-i="' + i + '" style="left:' + pct(bx[0]) + ";top:" + pct(bx[1]) +
        ";width:" + pct(bx[2]) + ";height:" + pct(bx[3]) + '" title="Seguir esta pessoa"></div>';
    });
    tw.zones.forEach(function (z, i) {
      html += '<div class="zone" style="left:' + pct(z[0]) + ";top:" + pct(z[1]) + ";width:" + pct(z[2]) + ";height:" + pct(z[3]) +
        '"><button class="zx" data-z="' + i + '" title="Remover esta área">×</button></div>';
    });
    L.innerHTML = html;
    var n = tw.data.people.length;
    $("tInfo").textContent = tw.note + (n ? n + (n === 1 ? " pessoa encontrada" : " pessoas encontradas") + " neste quadro (" + fmtClock(tw.at) + " do vídeo). " :
      "Não encontrei ninguém neste quadro. Leve a agulha a um momento em que o alvo apareça bem. ") +
      (tw.old && tw.old.box && tw.chosen < 0 ? "Este vídeo já tem um alvo salvo; escolher outro substitui." : "");
  }
  function fmtClock(s) { s = Math.max(0, Math.round(s)); var m = Math.floor(s / 60), h = Math.floor(m / 60); m %= 60; s %= 60;
    return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (s < 10 ? "0" : "") + s; }
  function openTargetModal() {
    $("tResult").textContent = ""; $("tResult").className = "result";
    $("tOnlyClip").checked = !!(tw.old && tw.old.scope === "clip");
    $("tRemove").hidden = !tw.old;
    $("tImg").src = fileURL(tw.thumbFile) + "?" + Date.now();
    setTMode(tw.data.people.length ? "alvo" : "ignorar");
    drawTargetLayer();
    $("targetModal").classList.add("show");
  }
  function closeTargetModal() {
    $("targetModal").classList.remove("show");
    if (tw) { try { fs.unlinkSync(tw.thumbFile); } catch (e) {} }
    tw = null;
  }
  $("closeTarget").addEventListener("click", closeTargetModal);
  $("tCancel").addEventListener("click", closeTargetModal);
  $("targetModal").addEventListener("mousedown", function (e) { if (e.target === $("targetModal")) closeTargetModal(); });
  $("tMode").addEventListener("click", function (e) { var b = e.target.closest("button"); if (b && tw) setTMode(b.dataset.v); });
  $("tLayer").addEventListener("click", function (e) {
    if (!tw) return;
    var zx = e.target.closest(".zx");
    if (zx) { tw.zones.splice(Number(zx.dataset.z), 1); drawTargetLayer(); e.stopPropagation(); return; }
    var pb = e.target.closest(".pbox");
    if (pb && tw.mode === "alvo") { var i = Number(pb.dataset.i); tw.chosen = tw.chosen === i ? -1 : i; drawTargetLayer(); }
  });
  // desenhar area para ignorar
  (function () {
    var st = $("tStage"), drag = null, live = null;
    function rel(e) { var r = st.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; }
    st.addEventListener("mousedown", function (e) {
      if (!tw || tw.mode !== "ignorar" || e.target.closest(".zx")) return;
      drag = rel(e); e.preventDefault();
      live = document.createElement("div"); live.className = "zone live"; $("tLayer").appendChild(live);
    });
    window.addEventListener("mousemove", function (e) {
      if (!drag) return;
      var p = rel(e), x = Math.min(drag[0], p[0]), y = Math.min(drag[1], p[1]);
      live.style.left = pct(x); live.style.top = pct(y);
      live.style.width = pct(Math.abs(p[0] - drag[0])); live.style.height = pct(Math.abs(p[1] - drag[1]));
    });
    window.addEventListener("mouseup", function (e) {
      if (!drag) return;
      var p = rel(e), z = [Math.min(drag[0], p[0]), Math.min(drag[1], p[1]), Math.abs(p[0] - drag[0]), Math.abs(p[1] - drag[1])];
      drag = null;
      if (z[2] > 0.02 && z[3] > 0.02) tw.zones.push(z.map(function (v) { return Math.round(v * 10000) / 10000; }));
      drawTargetLayer();
    });
  })();
  // miniatura redonda do alvo (rosto, ou o alto da caixa) para mostrar no painel
  function makeThumb(p) {
    try {
      var img = $("tImg"), W = img.naturalWidth, H = img.naturalHeight;
      var r = p.face || [p.box[0] + p.box[2] * 0.2, p.box[1], p.box[2] * 0.6, p.box[3] * 0.25];
      var cx = (r[0] + r[2] / 2) * W, cy = (r[1] + r[3] / 2) * H, side = Math.max(r[2] * W, r[3] * H) * 1.5;
      var cv = document.createElement("canvas"); cv.width = cv.height = 64;
      cv.getContext("2d").drawImage(img, cx - side / 2, cy - side / 2, side, side, 0, 0, 64, 64);
      return cv.toDataURL("image/jpeg", 0.85);
    } catch (e) { return ""; }
  }
  $("tSave").addEventListener("click", function () {
    if (!tw) return;
    var keepOld = tw.chosen < 0 && tw.old && tw.old.box;
    if (tw.chosen < 0 && !keepOld && !tw.zones.length) {
      $("tResult").className = "result err";
      $("tResult").textContent = "Clique numa pessoa para escolher o alvo, ou marque uma área para ignorar.";
      return;
    }
    var p = tw.chosen >= 0 ? tw.data.people[tw.chosen] : null;
    var rec = {
      t: p ? tw.at : (keepOld ? tw.old.t : null),
      box: p ? p.box : (keepOld ? tw.old.box : null),
      thumb: p ? makeThumb(p) : (keepOld ? tw.old.thumb : ""),
      zones: tw.zones,
      name: path.basename(tw.clip.path || "")
    };
    var only = $("tOnlyClip").checked;
    if (!only && tw.old && tw.old.scope === "clip") removeTarget(tw.clip, "clip");
    save(only ? tKeyClip(tw.clip.path, tw.clip.nodeId) : tKeyVideo(tw.clip.path), JSON.stringify(rec));
    selInfo = tw.sel;
    closeTargetModal();
    targetChip();
    setStatus(rec.box ? "Alvo salvo. Agora é só trackear." : "Áreas para ignorar salvas.", "ok");
  });
  $("tRemove").addEventListener("click", function () {
    if (!tw || !tw.old) return;
    removeTarget(tw.clip, tw.old.scope);
    selInfo = tw.sel;
    closeTargetModal();
    targetChip();
    setStatus("Alvo e áreas removidos deste vídeo.", "ok");
  });

  // ------------------------------------------------------------ fila
  var queue = [], cancelled = false, current = null, lastSel = null;
  var ICON = { queued: ["Queue"], running: ["Track", "c-accent"], ok: ["Ok", "c-ok"], fail: ["Fail", "c-err"], skip: ["Fail", "c-warn"], cancel: ["CancelQueue"] };
  var ST = { queued: "Na fila", ok: "Pronto", fail: "Falhou", skip: "Pulado", cancel: "Cancelado" };

  // render incremental: cada item tem o seu <li>, assim as animacoes nao reiniciam a cada atualizacao
  function rowHTML(it) {
    var st = it.state === "running" ? Math.round(it.progress * 100) + "%" : ST[it.state];
    if (it.state === "ok" && typeof it.conf === "number") {
      var pc = Math.round(it.conf * 100), lv = pc >= 90 ? "hi" : pc >= 70 ? "mid" : "lo";
      st = '<span class="conf ' + lv + '" title="Seguiu o alvo com certeza em ' + pc + '% do tempo">' + pc + "%</span>" + st;
    }
    var map = "";
    if (it.state === "ok" && it.segments && it.segments.length) {
      var D = Math.max(0.1, it.dur), NM = { o: "seguindo", d: "em dúvida (câmera parada)", l: "perdido (câmera parada)" };
      map = '<div class="cmap" title="Verde: seguindo · Amarelo: em dúvida · Vermelho: perdido. Clique para ir até o trecho.">' +
        it.segments.map(function (g) {
          return '<span class="' + g[2] + '" data-t="' + g[0] + '" style="left:' + (g[0] / D * 100).toFixed(3) + "%;width:" +
            (Math.max(0.4, (g[1] - g[0]) / D * 100)).toFixed(3) + '%" title="' + fmtClock(g[0]) + "–" + fmtClock(g[1]) + " · " + NM[g[2]] + '"></span>';
        }).join("") + "</div>";
    }
    var sub = it.state === "running" ? '<div class="bar sub"><div style="width:' + Math.round(it.progress * 100) + '%"></div></div>' : "";
    var msg = it.msg ? '<div class="msg">' + esc(it.msg) + "</div>" : "";
    var tm = it.tthumb ? '<img class="tmini" src="' + it.tthumb + '" alt="" title="Alvo escolhido">' : "";
    return icon(ICON[it.state][0], ICON[it.state][1]) +
      '<span class="name">' + tm + esc(it.name) + '</span><span class="st">' + st + "</span>" + sub + map + msg;
  }
  function renderQueue() {
    $("qempty").style.display = queue.length ? "none" : "";
    var ul = $("queueList");
    while (ul.children.length > queue.length) ul.removeChild(ul.lastChild);
    queue.forEach(function (it, i) {
      var li = ul.children[i];
      if (!li) { li = document.createElement("li"); li.title = "Clique para encontrar na timeline"; ul.appendChild(li); }
      li.dataset.i = i;
      var key = it.state + "|" + Math.round(it.progress * 100) + "|" + it.msg + "|" + it.name + "|" + it.conf + "|" + (it.segments ? it.segments.length : 0) + "|" + (it.tthumb ? 1 : 0);
      if (li._key !== key) {
        var prevState = li._state;
        li.className = it.state;
        li.innerHTML = rowHTML(it);
        li._key = key; li._state = it.state;
        if (prevState && prevState !== it.state) {
          var ic = li.querySelector(".ico");
          if (it.state === "ok") ic.classList.add("pop");
          else if (it.state === "fail" || it.state === "skip") ic.classList.add("shake");
        }
      }
    });
    var active = queue.filter(function (it) { return it.inRun; });
    var idx = active.findIndex(function (it) { return it.state === "running"; });
    var done = active.filter(function (it) { return it.state !== "queued" && it.state !== "running"; }).length;
    $("qcount").textContent = active.length ? "[" + (idx >= 0 ? idx + 1 : done) + "/" + active.length + "]" : "";
    var tot = 0, prog = 0;
    active.forEach(function (it) {
      var w = it.dur || 1; tot += w;
      prog += (it.state === "running" ? it.progress : (it.state === "queued" ? 0 : 1)) * w;
    });
    $("overall").style.width = (tot ? Math.round(prog / tot * 100) : 0) + "%";
    overallFrac = tot ? prog / tot : 0;
    activeCount = active.length; activeIdx = idx >= 0 ? idx + 1 : done;
    if (busy) taskbar.set(overallFrac);
  }
  var overallFrac = 0, activeCount = 0, activeIdx = 0;


  $("queueList").addEventListener("click", async function (e) {
    var li = e.target.closest("li"); if (!li || !lastSel) return;
    var it = queue[Number(li.dataset.i)];
    var seg = e.target.closest(".cmap span");
    if (seg && typeof it.start === "number") {
      try { await host("gta_seek(" + JSON.stringify(lastSel.sequenceId) + "," + (it.start + Number(seg.dataset.t)) + ")"); }
      catch (err) { setStatus(err.message, "err"); }
      return;
    }
    try { await host("gta_selectClip(" + JSON.stringify(lastSel.sequenceId) + "," + JSON.stringify(it.nodeId) + ")"); }
    catch (err) { setStatus(err.message, "err"); }
  });

  // tempo estimado: segundos de video processados por segundo de relogio
  var eta = { start: 0 };
  function updateEta() {
    var total = 0, processed = 0;
    queue.forEach(function (it) {
      if (!it.inRun || it.state === "skip") return;
      total += it.dur;
      if (it.state === "running") processed += it.dur * it.progress;
      else if (it.state !== "queued") processed += it.dur;
    });
    if (paused) { $("etaText").textContent = "pausada"; return; }
    var elapsed = (Date.now() - eta.start) / 1000;
    if (!busy || elapsed < 3 || processed <= 0) { $("eta").hidden = !busy; $("etaText").textContent = busy ? "calculando…" : ""; return; }
    $("eta").hidden = false;
    $("etaText").textContent = "≈ " + fmtTime((total - processed) / (processed / elapsed)) + " restantes";
  }

  // o instalador grava em python_path.txt o Python que ele encontrou ou instalou
  function defaultPy() {
    try {
      var t = fs.readFileSync(path.join(EXT, "python_path.txt"), "utf8").trim();
      if (t) return t;
    } catch (e) {}
    return IS_WIN ? "py -3" : "python3";
  }
  // separa o comando respeitando aspas: "C:\Users\Lucas Chedick\python.exe" -3
  function splitCmd(str) {
    var out = [], re = /"([^"]*)"|(\S+)/g, m;
    while ((m = re.exec(str))) out.push(m[1] !== undefined ? m[1] : m[2]);
    return out;
  }
  function pyCmd() {
    var parts = splitCmd($("py").value.trim());
    return { cmd: parts[0] || (IS_WIN ? "py" : "python3"), args: parts.slice(1) };
  }
  function killTree(p) {
    if (!p) return;
    try {
      if (IS_WIN) cp.spawn("taskkill", ["/PID", String(p.pid), "/T", "/F"], { windowsHide: true });
      else p.kill("SIGTERM");
    } catch (e) {}
  }

  function runEngine(it, sel, outFile, onProgress) {
    return new Promise(function (resolve, reject) {
      var py = pyCmd();
      var video = it.path, useProxy = false;
      if ($("optProxy").checked && it.proxyPath && fs.existsSync(it.proxyPath)) { video = it.proxyPath; useProxy = true; }
      var args = py.args.concat([
        path.join(EXT, "engine", "rastreador.py"),
        "--video", video, "--start", String(it.inPoint), "--end", String(it.outPoint),
        "--out", outFile, "--modo", modo, "--qualidade", qual,
        "--deadzone", String(Number($("dz").value) / 100),
        "--suavidade", String(Number($("sv").value) / 10),
        "--posicao", String(Number($("pos").value) / 100),
        "--seq-w", String(sel.seqW), "--seq-h", String(sel.seqH),
        "--scale-percent", $("fill").checked ? "0" : String(it.scale),
        "--zoom", String(Number($("zoom").value) / 100),
        "--rosto", $("optFaceAlways").checked ? "sempre" : "duvida"
      ]);
      if ($("vert").checked) args.push("--vertical", "--altura", String(Number($("alt").value) / 100));
      var tg = targetFor(it);
      it.tthumb = tg && tg.box ? tg.thumb : "";
      if (tg && tg.box && typeof tg.t === "number") args.push("--alvo-t", String(tg.t), "--alvo-box", tg.box.join(","));
      if (tg && tg.zones && tg.zones.length) args.push("--ignorar", tg.zones.map(function (z) { return z.join(","); }).join(";"));
      if (useProxy) args.push("--orig-video", it.path);
      addLog("> " + py.cmd + " " + args.join(" ") + "\n");
      var p, errBuf = "";
      try { p = cp.spawn(py.cmd, args, { windowsHide: true, env: PY_ENV }); }
      catch (e) { return reject(new Error("Não consegui iniciar o Python (" + py.cmd + ").")); }
      current = p;
      p.stdout.on("data", function (b) {
        String(b).split(/\r?\n/).forEach(function (line) {
          var m = /^PROGRESS ([\d.]+)/.exec(line);
          if (m) onProgress(Math.min(0.99, Number(m[1])));
          else if (line.trim()) addLog(line + "\n");
        });
      });
      p.stderr.on("data", function (b) { errBuf += String(b); addLog(String(b)); });
      p.on("error", function () { reject(new Error("Python não encontrado (" + py.cmd + "). Use \"Testar Python\" nas Configurações.")); });
      p.on("close", function (code) {
        current = null;
        if (cancelled) return reject(new Error("__cancel__"));
        if (code === 0) return resolve(useProxy);
        var m = /ERRO: (.*)/.exec(errBuf);
        var hint = /No module named/.test(errBuf) ? " Rode o instalador de novo." : "";
        reject(new Error((m ? m[1].trim() : "O rastreamento falhou (código " + code + ").") + hint));
      });
    });
  }

  async function processItem(it, sel) {
    var outFile = path.join(os.tmpdir(), "gta_" + Date.now() + "_" + Math.random().toString(36).slice(2) + ".json");
    var t0 = Date.now();
    var usedProxy = await runEngine(it, sel, outFile, function (p) { it.progress = p; renderQueue(); updateEta(); });
    var data = JSON.parse(fs.readFileSync(outFile, "utf8"));
    try { fs.unlinkSync(outFile); } catch (e) {}
    var payload = {
      sequenceId: sel.sequenceId, nodeId: it.nodeId, inPoint: it.inPoint,
      setScale: $("fill").checked, scalePercent: data.scale_percent, interp: data.interp,
      centerY: !!(data.crop_height < data.source_height - 1 && !data.vertical && $("fill").checked),
      keys: data.keys.map(function (k) { var o = { t: k.t, nx: k.nx }; if (k.ny !== undefined) o.ny = k.ny; return o; })
    };
    var res = await host("gta_apply(" + JSON.stringify(payload) + ")");
    it.conf = Number(data.detected_ratio);
    it.segments = data.segments || null;
    var spans = data.check || [];
    var notes = [];
    if (spans.length) notes.push(spans.length + (spans.length === 1 ? " trecho para conferir" : " trechos para conferir"));
    if ($("optMarkers").checked && typeof it.start === "number") {
      try {
        await host("gta_markers(" + JSON.stringify({ sequenceId: sel.sequenceId, clipStart: it.start, clipEnd: it.end, spans: spans }) + ")");
      } catch (e) { addLog("marcadores: " + e.message + "\n"); }
    }
    if (data.vertical_requested && !data.vertical) notes.push("sem espaço para seguir na altura");
    if ($("fill").checked && Number($("zoom").value) > 100 && data.upscale) notes.push("zoom perde nitidez");
    // "Scale to Frame Size" faz o Premiere jogar fora a resolucao extra (nao da para ler pelo script: so um alerta)
    if ($("fill").checked && it.srcW > sel.seqW && it.srcH > sel.seqH && Math.abs(Number(it.scale) - 100) < 0.01)
      notes.push('confira se "Scale to Frame Size" está desligado');
    return res.count + " keyframes · " + fmtTime((Date.now() - t0) / 1000) + (usedProxy ? " · via proxy" : "") +
      (notes.length ? " · " + notes.join(" · ") : "");
  }

  function setBusy(b) {
    busy = b;
    ["run", "clear", "updateBtn", "hdrUpdate", "retry"].forEach(function (id) { $(id).disabled = b; });
    $("runBtns").hidden = !b; $("cancel").disabled = false;
    if (b) $("retry").hidden = true;
    if (!b) { paused = false; $("pause").classList.remove("paused"); $("pauseTxt").textContent = "Pausar fila"; setIcon($("pauseIco"), "Pause"); }
  }

  // processa os itens marcados com inRun e estado "queued"
  var paused = false, pausedAt = 0;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function waitIfPaused() {
    if (!paused) return;
    setStatus("Fila pausada. Clique em Continuar quando quiser.");
    taskbar.state(8);
    while (paused && !cancelled) await sleep(250);
    if (!cancelled) { setStatus(""); taskbar.state(2); }
  }
  async function runQueue(sel) {
    cancelled = false; paused = false; setBusy(true); eta.start = Date.now();
    taskbar.start();
    $("restart").classList.remove("show");
    renderQueue(); updateEta();
    var etaTimer = setInterval(updateEta, 1000);
    for (var i = 0; i < queue.length; i++) {
      var it = queue[i];
      if (!it.inRun || it.state !== "queued") continue;
      await waitIfPaused();
      if (cancelled) { it.state = "cancel"; continue; }
      it.state = "running"; it.progress = 0; it.msg = ""; renderQueue();
      try {
        it.msg = await processItem(it, sel);
        it.state = "ok"; it.progress = 1;
        if (soundMode === "clip") play("Alert_OK.mp3");
      } catch (e) {
        if (e.message === "__cancel__" || cancelled) { it.state = "cancel"; it.msg = ""; }
        else { it.state = "fail"; it.msg = e.message; if (soundMode === "clip") play("Alert_FAIL.mp3"); }
      }
      renderQueue();
    }
    queue.forEach(function (it) { if (it.state === "queued") it.state = "cancel"; });
    clearInterval(etaTimer);
    var elapsed = (Date.now() - eta.start) / 1000;
    setBusy(false); renderQueue(); $("eta").hidden = true;

    var run = queue.filter(function (q) { return q.inRun; });
    var ok = run.filter(function (q) { return q.state === "ok"; }).length;
    var bad = run.filter(function (q) { return q.state === "fail" || q.state === "skip"; }).length;
    var failed = queue.filter(function (q) { return q.state === "fail"; }).length;
    $("retry").hidden = !failed || cancelled;
    lastQueueSummary = queue.map(function (q) { return "- " + q.name + ": " + ST[q.state] + (q.msg ? " (" + q.msg + ")" : ""); }).join("\n");
    var clipsTxt = function (n) { return n + (n === 1 ? " clipe trackeado" : " clipes trackeados"); };
    if (cancelled) {
      setStatus("Fila cancelada. " + ok + " de " + run.length + (run.length === 1 ? " clipe trackeado." : " clipes trackeados."));
      taskbar.stop();
    } else if (bad) {
      setStatus(ok + " de " + run.length + (run.length === 1 ? " clipe trackeado" : " clipes trackeados") + " · " + bad + " com problema (veja a fila).", "err", true);
      if (soundMode === "queue") play("Alert_FAIL.mp3");
      taskbar.finish(true);
      notifyEnd("Fila terminada com problemas", ok + " de " + run.length + " · " + bad + " com problema. Veja a fila no painel.");
    } else {
      var low = run.filter(function (q) { return q.state === "ok" && (q.conf < 0.7 || /para conferir/.test(q.msg || "")); }).length;
      showMission(clipsTxt(ok), fmtTime(elapsed), low ? low + (low === 1 ? " para conferir" : " para conferir") : "");
      if (soundMode === "queue") play("Alert_OK.mp3");
      taskbar.finish(false);
      notifyEnd("Missão cumprida!", clipsTxt(ok) + " em " + fmtTime(elapsed) + ".");
    }
  }

  $("run").addEventListener("click", async function () {
    if (busy) return;
    $("log").textContent = ""; setStatus("");
    var sel;
    try {
      sel = await host("gta_getSelectedClips()");
    } catch (e) { setStatus(e.message, "err"); return; }
    lastSel = sel;
    $("queueList").innerHTML = "";
    queue = sel.clips.map(function (c) {
      return Object.assign(c, {
        state: c.skip ? "skip" : "queued", msg: c.skip || "", progress: 0, inRun: true,
        dur: Math.max(0.1, (c.outPoint || 0) - (c.inPoint || 0))
      });
    });
    await runQueue(sel);
  });

  $("retry").addEventListener("click", async function () {
    if (busy || !lastSel) return;
    setStatus("");
    queue.forEach(function (it) {
      it.inRun = it.state === "fail";
      if (it.inRun) { it.state = "queued"; it.msg = ""; it.progress = 0; it.conf = undefined; it.segments = null; }
    });
    await runQueue(lastSel);
  });

  $("pause").addEventListener("click", function () {
    if (!busy) return;
    paused = !paused;
    $("pause").classList.toggle("paused", paused);
    $("pauseTxt").textContent = paused ? "Continuar" : "Pausar fila";
    setIcon($("pauseIco"), paused ? "Return" : "Pause");
    if (paused) { pausedAt = Date.now(); setStatus("Pausando… o clipe atual termina e a fila espera."); }
    else { eta.start += Date.now() - pausedAt; setStatus(""); }
    taskbar.state(paused ? 8 : 2);
  });

  $("cancel").addEventListener("click", function () {
    if (!busy) return;
    cancelled = true; paused = false; $("cancel").disabled = true;
    setStatus("Cancelando…");
    killTree(current);
  });

  // ------------------------------------------------------------ barra de progresso no icone (Windows)
  // Um PowerShell fica aberto durante a fila e atualiza o icone do Premiere na barra de tarefas
  // (ITaskbarList3), recebendo comandos pelo stdin: "p 42" (porcentagem), "s 2" (estado), "q" (sair).
  // Estados: 0 = sem barra, 2 = normal (verde), 4 = erro (vermelho), 8 = pausado (amarelo).
  var taskbar = (function () {
    var proc = null, last = -1;
    var script = [
      "Add-Type -TypeDefinition @'",
      "using System; using System.Runtime.InteropServices;",
      "namespace GTAB {",
      " [ComImport, Guid(\"ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]",
      " public interface ITaskbarList3 {",
      "  void HrInit(); void AddTab(IntPtr h); void DeleteTab(IntPtr h); void ActivateTab(IntPtr h); void SetActiveAlt(IntPtr h);",
      "  void MarkFullscreenWindow(IntPtr h, [MarshalAs(UnmanagedType.Bool)] bool f);",
      "  void SetProgressValue(IntPtr h, ulong done, ulong total);",
      "  void SetProgressState(IntPtr h, int flags);",
      " }",
      " [ComImport, Guid(\"56FDF344-FD6D-11d0-958A-006097C9A090\"), ClassInterface(ClassInterfaceType.None)]",
      " public class TaskbarList {}",
      " public static class TB {",
      "  static ITaskbarList3 t;",
      "  public static void Init() { t = (ITaskbarList3)new TaskbarList(); t.HrInit(); }",
      "  public static void Value(IntPtr h, int v) { t.SetProgressValue(h, (ulong)v, 100UL); }",
      "  public static void State(IntPtr h, int s) { t.SetProgressState(h, s); }",
      " }",
      "}",
      "'@",
      "[GTAB.TB]::Init()",
      "$pp = Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
      "if (-not $pp) { exit 1 }",
      "$h = $pp.MainWindowHandle",
      "while ($true) {",
      "  $l = [Console]::In.ReadLine()",
      "  if ($l -eq $null -or $l -eq 'q') { break }",
      "  $a = $l.Split(' ')",
      "  try { if ($a[0] -eq 'p') { [GTAB.TB]::Value($h, [int]$a[1]) } elseif ($a[0] -eq 's') { [GTAB.TB]::State($h, [int]$a[1]) } } catch {}",
      "}",
      "try { [GTAB.TB]::State($h, 0) } catch {}"
    ].join("\n");
    function send(line) { try { if (proc && proc.stdin.writable) proc.stdin.write(line + "\n"); } catch (e) {} }
    function start() {
      if (!IS_WIN) return;
      stop(); last = -1;
      try {
        var enc = req("buffer").Buffer.from(script, "utf16le").toString("base64");
        proc = cp.spawn("powershell", ["-NoProfile", "-NonInteractive", "-Sta", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { windowsHide: true });
        proc.on("error", function () { proc = null; });
        proc.on("close", function () { proc = null; });
        proc.stderr.on("data", function (b) { addLog("barra do ícone: " + b); });
        send("s 2"); send("p 0");
      } catch (e) { proc = null; }
    }
    function set(frac) {
      var v = Math.max(0, Math.min(100, Math.round(frac * 100)));
      if (v === last) return;
      last = v; send("p " + v);
    }
    function state(s) { send("s " + s); }
    function finish(err) {
      if (!proc) return;
      send("p 100"); send("s " + (err ? 4 : 2));
      setTimeout(stop, err ? 4000 : 1500);
    }
    function stop() {
      if (!proc) return;
      send("s 0"); send("q");
      var p = proc; proc = null;
      setTimeout(function () { try { p.kill(); } catch (e) {} }, 2000);
    }
    return { start: start, set: set, state: state, finish: finish, stop: stop };
  })();

  // ------------------------------------------------------------ limpar motion
  $("clear").addEventListener("click", async function () {
    if (busy) return;
    try {
      var res = await host("gta_clearMotion()");
      var msg = "Motion limpo em " + res.count + (res.count === 1 ? " clipe." : " clipes.");
      if (res.fails && res.fails.length) msg += " Não consegui limpar: " + res.fails.join(", ");
      setStatus(msg, res.fails && res.fails.length ? "err" : "ok", true);
    } catch (e) { setStatus(e.message, "err"); }
  });

  // ------------------------------------------------------------ atualizacao
  function cmpVer(a, b) {
    var pa = String(a).replace(/^v/i, "").split(/[.-]/).map(Number), pb = String(b).replace(/^v/i, "").split(/[.-]/).map(Number);
    for (var i = 0; i < 3; i++) { var d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
    return 0;
  }
  function httpGet(url, toFile, redirects) {
    redirects = redirects || 0;
    return new Promise(function (resolve, reject) {
      var r = https.get(url, { headers: { "User-Agent": "GrandTrackerAuto", "Accept": toFile ? "application/octet-stream" : "application/vnd.github+json" } }, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
          res.resume(); return resolve(httpGet(res.headers.location, toFile, redirects + 1));
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error("HTTP " + res.statusCode)); }
        if (toFile) {
          var f = fs.createWriteStream(toFile);
          res.pipe(f); f.on("finish", function () { f.close(function () { resolve(toFile); }); }); f.on("error", reject);
        } else {
          var buf = ""; res.setEncoding("utf8");
          res.on("data", function (c) { buf += c; });
          res.on("end", function () { try { resolve(JSON.parse(buf)); } catch (e) { reject(e); } });
        }
      });
      r.on("error", reject);
      r.setTimeout(20000, function () { r.destroy(new Error("tempo esgotado")); });
    });
  }

  var latest = null;
  async function checkUpdate(silent) {
    var btn = $("hdrUpdate");
    if (!silent) btn.classList.add("spin");
    try {
      var rel = await httpGet("https://api.github.com/repos/" + INFO.repo + "/releases/latest");
      var asset = (rel.assets || []).filter(function (a) { return /\.zip$/i.test(a.name); })[0];
      if (rel.tag_name && cmpVer(rel.tag_name, INFO.version) > 0 && asset) {
        latest = { version: rel.tag_name.replace(/^v/i, ""), url: asset.browser_download_url };
        $("updateText").textContent = "Nova versão v" + latest.version + " disponível";
        $("updateBar").classList.add("show");
        btn.classList.add("has-update");
        btn.title = "Atualizar para v" + latest.version;
      } else {
        latest = null; btn.classList.remove("has-update"); btn.title = "Verificar atualizações";
        if (!silent) {
          setStatus("Você já está na versão mais recente (v" + INFO.version + ").", "ok", true);
          var nb = document.createElement("button");
          nb.className = "btn secondary small notes-btn"; nb.textContent = "Ver notas da versão";
          nb.addEventListener("click", function () { openNotes(); });
          $("status").appendChild(nb);
        }
      }
    } catch (e) {
      if (!silent) setStatus("Não consegui verificar atualizações (" + e.message + ").", "err");
    }
    btn.classList.remove("spin");
  }
  $("hdrUpdate").addEventListener("click", function () {
    if (busy) return;
    if (latest) doUpdate(); else checkUpdate(false);
  });

  function findPluginRoot(dir, depth) {
    if (fs.existsSync(path.join(dir, "CSXS", "manifest.xml"))) return dir;
    if (depth <= 0) return null;
    var ents = fs.readdirSync(dir, { withFileTypes: true });
    for (var i = 0; i < ents.length; i++) {
      if (ents[i].isDirectory()) { var r = findPluginRoot(path.join(dir, ents[i].name), depth - 1); if (r) return r; }
    }
    return null;
  }
  function copyDir(src, dst) {
    if (!fs.existsSync(dst)) fs.mkdirSync(dst, { recursive: true });
    fs.readdirSync(src, { withFileTypes: true }).forEach(function (e) {
      var s = path.join(src, e.name), d = path.join(dst, e.name);
      if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
    });
  }

  async function doUpdate() {
    if (!latest || busy) return;
    setBusy(true); $("cancel").hidden = true;
    try {
      var tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gta_upd_"));
      var zip = path.join(tmp, "update.zip"), out = path.join(tmp, "x");
      setStatus("Baixando v" + latest.version + "…");
      await httpGet(latest.url, zip);
      setStatus("Instalando…");
      if (IS_WIN) await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command",
        "Expand-Archive -LiteralPath '" + zip.replace(/'/g, "''") + "' -DestinationPath '" + out.replace(/'/g, "''") + "' -Force"]);
      else await exec("ditto", ["-x", "-k", zip, out]);
      var root = findPluginRoot(out, 3);
      if (!root) throw new Error("O pacote baixado não parece ser o plugin.");
      copyDir(root, EXT);
      var reqFile = path.join(EXT, "engine", "requirements.txt");
      if (fs.existsSync(reqFile)) {
        setStatus("Atualizando bibliotecas do Python…");
        var py = pyCmd();
        try { addLog(await exec(py.cmd, py.args.concat(["-m", "pip", "install", "--upgrade", "-r", reqFile]), { env: PY_ENV })); }
        catch (e) { addLog("pip: " + e.message + "\n"); }
      }
      $("updateBar").classList.remove("show"); $("hdrUpdate").classList.remove("has-update");
      setStatus("Atualizado para v" + latest.version + "! Reinicie o Premiere para concluir.", "ok", true);
      latest = null;
      if (IS_WIN || IS_MAC) $("restart").classList.add("show");
      play("Alert_OK.mp3");
    } catch (e) {
      setStatus("Falha na atualização: " + e.message, "err", true);
      play("Alert_FAIL.mp3");
    }
    setBusy(false);
  }
  $("updateBtn").addEventListener("click", doUpdate);

  // ------------------------------------------------------------ reiniciar o premiere
  // O Premiere encerra junto com ele todos os processos que o painel abriu. Por isso o
  // "vigia" que espera o Premiere fechar e abre de novo e criado pelo WMI do Windows
  // (fica fora do grupo de processos do Premiere e sobrevive ao fechamento).
  // Se a pessoa cancelar o "salvar?", o Premiere nao fecha e o vigia desiste em 3 min.
  // Registro do que aconteceu: %TEMP%\GrandTrackerAuto_restart.log
  function watcherScript(proj) {
    return [
      "$log = Join-Path $env:TEMP 'GrandTrackerAuto_restart.log'",
      "function L($m) { Add-Content -Path $log -Value ((Get-Date -Format s) + ' ' + $m) }",
      "L 'vigia iniciado'",
      "$p = Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue | Select-Object -First 1",
      "if (-not $p) { L 'Premiere nao encontrado'; exit 1 }",
      "$id = $p.Id",
      "$exe = $p.Path",
      "if (-not $exe) { $exe = (Get-CimInstance Win32_Process -Filter (\"ProcessId=$id\")).ExecutablePath }",
      "L ('exe: ' + $exe)",
      "$limite = (Get-Date).AddMinutes(3)",
      "while ((Get-Process -Id $id -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $limite)) { Start-Sleep -Milliseconds 500 }",
      "if (Get-Process -Id $id -ErrorAction SilentlyContinue) { L 'Premiere nao fechou (salvar cancelado?)'; exit 2 }",
      "Start-Sleep -Seconds 3",
      "$proj = " + psStr(proj || ""),
      "$ok = $false",
      "if ($proj -and (Test-Path -LiteralPath $proj)) { try { Invoke-Item -LiteralPath $proj; $ok = $true; L ('reaberto pelo arquivo (como duplo clique): ' + $proj) } catch { L ('falhou abrir o arquivo: ' + $_) } }",
      "if (-not $ok) { Start-Process -FilePath $exe; L 'reaberto sem projeto' }"
    ].join("\n");
  }
  async function startWatcher(proj) {
    var enc = req("buffer").Buffer.from(watcherScript(proj), "utf16le").toString("base64");
    var cmdline = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand " + enc;
    try {
      var out = await psRun([
        "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = " + psStr(cmdline) + " }",
        "Write-Output $r.ReturnValue"
      ].join("; "));
      if (out.trim() === "0") return "wmi";
      addLog("WMI retornou " + out.trim() + "\n");
    } catch (e) { addLog("WMI: " + e.message + "\n"); }
    // plano B: tarefa agendada de uma vez so (tambem roda fora do Premiere)
    var task = "GrandTrackerAuto_Reiniciar";
    await exec("schtasks", ["/Create", "/F", "/SC", "ONCE", "/ST", "23:59", "/TN", task, "/TR", cmdline.length < 260 ? cmdline : "powershell.exe -NoProfile -WindowStyle Hidden -File \"" + writeWatcherFile(proj) + "\""]);
    await exec("schtasks", ["/Run", "/TN", task]);
    setTimeout(function () { exec("schtasks", ["/Delete", "/F", "/TN", task]).catch(function () {}); }, 4000);
    return "schtasks";
  }
  function writeWatcherFile(proj) {
    var f = path.join(os.tmpdir(), "GrandTrackerAuto_vigia.ps1");
    fs.writeFileSync(f, "\ufeff" + watcherScript(proj), "utf8");
    return f;
  }
  // Mac: um bash destacado (setsid) espera o Premiere fechar e abre de novo com "open"
  function startWatcherMac(proj) {
    var log = path.join(os.tmpdir(), "GrandTrackerAuto_restart.log");
    var sh = [
      'LOG=' + shq(log),
      'L() { echo "$(date +%Y-%m-%dT%H:%M:%S) $1" >> "$LOG"; }',
      'L "vigia iniciado"',
      'APP=$(lsappinfo info -only bundlepath "$(lsappinfo front)" | sed -E \'s/.*="(.*)"/\\1/\')',
      'case "$APP" in *"Premiere Pro"*.app) ;; *)',
      '  PID=$(pgrep -f "/Adobe Premiere Pro[^/]*\\.app/Contents/MacOS/" | head -n 1)',
      '  APP=$(ps -p "$PID" -o comm= | sed -E "s#(\\.app)/Contents/.*#\\1#") ;;',
      'esac',
      '[ -z "$APP" ] && { L "Premiere nao encontrado"; exit 1; }',
      'L "app: $APP"',
      // o lsappinfo lista os apps abertos com 'bundle path="..."' (nao pega processos auxiliares)
      'running() { lsappinfo list 2>/dev/null | grep -qF "\\"$APP\\""; }',
      'for i in $(seq 1 360); do running || break; sleep 0.5; done',
      'running && { L "Premiere nao fechou (salvar cancelado?)"; exit 2; }',
      'L "Premiere fechou"',
      'sleep 3',
      'PROJ=' + shq(proj || ""),
      'if [ -n "$PROJ" ] && [ -e "$PROJ" ]; then open -a "$APP" "$PROJ"; L "reaberto com $PROJ"; else open -a "$APP"; L "reaberto"; fi'
    ].join("\n");
    var child = cp.spawn("/bin/bash", ["-c", sh], { detached: true, stdio: "ignore" });
    child.unref();
    return "bash";
  }
  function shq(t) { return "'" + String(t).replace(/'/g, "'\\''") + "'"; }
  var REOPEN_FILE = path.join(os.tmpdir(), "GrandTrackerAuto_reabrir.json");
  // depois de reiniciar: se o Premiere abriu sem o projeto, o painel abre pela API do Premiere
  async function reopenAfterRestart() {
    var info;
    try { info = JSON.parse(fs.readFileSync(REOPEN_FILE, "utf8")); } catch (e) { return; }
    try { fs.unlinkSync(REOPEN_FILE); } catch (e) {}
    if (!info || !info.path || Date.now() - info.t > 15 * 60 * 1000 || !fs.existsSync(info.path)) return;
    await sleep(6000);
    var cur = "";
    try { cur = await evalES("app.project && app.project.path ? app.project.path : ''"); } catch (e) {}
    var norm = function (p) { return String(p || "").replace(/\\/g, "/").toLowerCase(); };
    if (norm(cur) === norm(info.path)) { addLog("reinício: projeto já aberto\n"); return; }
    addLog("reinício: abrindo o projeto pela API do Premiere\n");
    await evalES("app.openDocument(" + JSON.stringify(info.path) + ", true, false, true)");
  }
  async function restartPremiere() {
    var b = this && this.tagName ? this : $("restart");
    b.disabled = true;
    try {
      var proj = "";
      try { proj = await evalES("app.project && app.project.path ? app.project.path : ''"); } catch (e) {}
      if (/^EvalScript error/i.test(proj)) proj = "";
      setStatus("Reiniciando o Premiere…", "ok", true);
      if (proj) { try { fs.writeFileSync(REOPEN_FILE, JSON.stringify({ path: proj, t: Date.now() })); } catch (e) {} }
      var how = IS_MAC ? startWatcherMac(proj) : await startWatcher(proj);
      addLog("vigia iniciado via " + how + "\n");
      setTimeout(function () { evalES("app.quit()"); }, 1200);
      setTimeout(function () { b.disabled = false; }, 15000);   // se cancelou o salvar, libera o botao
    } catch (e) {
      addLog("reiniciar: " + e.message + "\n");
      setStatus("Não consegui reiniciar automaticamente. Feche e abra o Premiere manualmente.", "err", true);
      b.disabled = false;
    }
  }
  $("restart").addEventListener("click", restartPremiere);
  $("restartNow").addEventListener("click", restartPremiere);
  setTimeout(reopenAfterRestart, 500);

  // ------------------------------------------------------------ notas da versao
  // le o CHANGELOG.md do plugin: "## v1.2.3" abre uma versao, "- " e "  - " sao itens
  function parseChangelog() {
    var txt = "";
    try { txt = fs.readFileSync(path.join(EXT, "CHANGELOG.md"), "utf8"); } catch (e) { return []; }
    var out = [], cur = null;
    txt.split(/\r?\n/).forEach(function (line) {
      var m = /^##\s+v?([\d.]+)(?:\s*[—–·-]\s*(.+))?$/.exec(line);
      if (m) { cur = { version: m[1], date: (m[2] || "").trim(), lines: [] }; out.push(cur); return; }
      if (cur && line.trim()) cur.lines.push(line);
    });
    return out;
  }
  function inlineMd(t) { return esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<b>$1</b>"); }
  function versionHTML(v) {
    var html = "", depth = -1;
    v.lines.forEach(function (line) {
      var m = /^(\s*)-\s+(.*)$/.exec(line);
      if (!m) { html += (depth >= 0 ? "</ul>".repeat(depth + 1) : "") + "<p>" + inlineMd(line) + "</p>"; depth = -1; return; }
      var d = m[1].length >= 2 ? 1 : 0;
      while (depth < d) { html += "<ul>"; depth++; }
      while (depth > d) { html += "</ul>"; depth--; }
      html += "<li>" + inlineMd(m[2]) + "</li>";
    });
    while (depth >= 0) { html += "</ul>"; depth--; }
    return html;
  }
  function openNotes() {
    var all = parseChangelog();
    var curr = all.filter(function (v) { return v.version === INFO.version; })[0] || all[0];
    $("notesTitle").textContent = "Novidades da v" + (curr ? curr.version : INFO.version);
    $("notesDate").textContent = curr && curr.date ? curr.date : "";
    if (!curr) { $("notesBody").innerHTML = "<p>Notas não encontradas.</p>"; }
    else {
      var older = all.filter(function (v) { return v !== curr; });
      $("notesBody").innerHTML = versionHTML(curr) + (older.length ?
        '<details class="older"><summary>Versões anteriores</summary>' +
        older.map(function (v) { return "<h4>v" + esc(v.version) + (v.date ? ' <span class="date">· ' + esc(v.date) + "</span>" : "") + "</h4>" + versionHTML(v); }).join("") + "</details>" : "");
    }
    $("notesModal").classList.add("show");
  }
  function closeNotes() { $("notesModal").classList.remove("show"); }
  $("closeNotes").addEventListener("click", closeNotes);
  $("notesModal").addEventListener("mousedown", function (e) { if (e.target === $("notesModal")) closeNotes(); });
  $("aboutNotes").addEventListener("click", function () { closeConfig(); openNotes(); });

  // ------------------------------------------------------------ notificacao do windows
  var AUMID = "LChedick.GrandTrackerAuto";
  function psRun(script) {
    var encoded = req("buffer").Buffer.from(script, "utf16le").toString("base64");
    return exec("powershell", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded]);
  }
  function psStr(t) { return "'" + String(t).replace(/'/g, "''") + "'"; }
  function xmlEsc(t) { return String(t).replace(/[<>&"']/g, function (c) { return { "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]; }); }
  var aumidReady = false;
  async function ensureAumid() {
    if (aumidReady) return;
    var iconFile = path.join(EXT, "assets", "icons", "Track_accent.png");
    await psRun([
      "$k = 'HKCU:\\Software\\Classes\\AppUserModelId\\" + AUMID + "'",
      "New-Item -Path $k -Force | Out-Null",
      "Set-ItemProperty -Path $k -Name DisplayName -Value 'Grand Tracker Auto'",
      "Set-ItemProperty -Path $k -Name IconUri -Value " + psStr(iconFile),
      "Set-ItemProperty -Path $k -Name IconBackgroundColor -Value '00000000'"
    ].join("; "));
    aumidReady = true;
  }
  // o Premiere esta em primeiro plano? No Windows, se nao estiver, ja faz o icone piscar na barra de tarefas
  async function premiereInFront(flashIfBehind) {
    try {
      if (IS_WIN) {
        var out = await psRun([
          "Add-Type -Namespace GTA -Name W -MemberDefinition @'",
          "[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
          "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);",
          "[StructLayout(LayoutKind.Sequential)] public struct FLASHWINFO { public uint cbSize; public IntPtr hwnd; public uint dwFlags; public uint uCount; public uint dwTimeout; }",
          "[DllImport(\"user32.dll\")] public static extern bool FlashWindowEx(ref FLASHWINFO f);",
          "'@",
          "$pid2 = [uint32]0",
          "[void][GTA.W]::GetWindowThreadProcessId([GTA.W]::GetForegroundWindow(), [ref]$pid2)",
          "$name = (Get-Process -Id $pid2 -ErrorAction SilentlyContinue).ProcessName",
          "if ($name -like 'Adobe Premiere Pro*' -or $name -like 'CEPHtmlEngine*') { 'FG'; exit }",
          "'BG'",
          flashIfBehind ? [
            "$pp = Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1",
            "if ($pp) { $f = New-Object GTA.W+FLASHWINFO; $f.cbSize = [uint32][Runtime.InteropServices.Marshal]::SizeOf($f); $f.hwnd = $pp.MainWindowHandle; $f.dwFlags = 14; $f.uCount = 0; $f.dwTimeout = 0; [void][GTA.W]::FlashWindowEx([ref]$f) }"
          ].join("\n") : ""
        ].join("\n"));
        return /FG/.test(out);
      }
      if (IS_MAC) {
        var o = await exec("/bin/bash", ["-c", 'lsappinfo info -only name "$(lsappinfo front)"']);
        return /Premiere/i.test(o);
      }
    } catch (e) { addLog("primeiro plano: " + e.message + "\n"); }
    return false;
  }
  async function notifyEnd(title, body) {
    if (!IS_WIN && !IS_MAC) return;
    var front = await premiereInFront(IS_WIN);
    if (front && $("optFgOnly").checked) return;
    notify(title, body);
  }
  async function notify(title, body, force) {
    if ((!IS_WIN && !IS_MAC) || (!force && !$("optNotify").checked)) return;
    if (IS_MAC) {
      try {
        await exec("osascript", ["-e", "display notification " + JSON.stringify(String(body)) + " with title " +
          JSON.stringify("Grand Tracker Auto") + " subtitle " + JSON.stringify(String(title))]);
      } catch (e) { addLog("notificação: " + e.message + "\n"); }
      return;
    }
    try {
      await ensureAumid();
      var xml = '<toast><visual><binding template="ToastGeneric"><text>' + xmlEsc(title) + "</text><text>" + xmlEsc(body) +
        '</text></binding></visual><audio silent="true"/></toast>';
      await psRun([
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
        "$x = New-Object Windows.Data.Xml.Dom.XmlDocument",
        "$x.LoadXml(" + psStr(xml) + ")",
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('" + AUMID + "').Show([Windows.UI.Notifications.ToastNotification]::new($x))"
      ].join("; "));
    } catch (e) { addLog("notificação: " + e.message + "\n"); }
  }
  // le no registro se as notificacoes estao ligadas (geral e para o Grand Tracker Auto)
  async function checkNotifyStatus() {
    var el = $("notifStatus");
    try {
      var out = await psRun([
        "$g = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications' -Name ToastEnabled -ErrorAction SilentlyContinue).ToastEnabled",
        "$a = (Get-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\" + AUMID + "' -Name Enabled -ErrorAction SilentlyContinue).Enabled",
        "Write-Output (\"$g|$a\")"
      ].join("; "));
      var parts = out.trim().split("|");
      if (parts[0] === "0") { el.className = "notif-status err"; el.textContent = "✗ As notificações estão desligadas no Windows (Configurações → Sistema → Notificações)."; }
      else if (parts[1] === "0") { el.className = "notif-status err"; el.textContent = "✗ O Windows está bloqueando as notificações do Grand Tracker Auto (Configurações → Sistema → Notificações)."; }
      else { el.className = "notif-status ok"; el.textContent = "✓ Notificações do Windows ativadas. (Se o \"Não perturbe\" estiver ligado, o Windows pode segurar o aviso.)"; }
    } catch (e) { el.className = "notif-status"; el.textContent = ""; }
  }
  if (!IS_WIN && !IS_MAC) $("notifBox").hidden = true;
  if (IS_MAC) { $("notifLabel").textContent = "Notificação do Mac ao terminar"; $("fgHint").hidden = true; }
  $("openConfig").addEventListener("click", function () {
    if (IS_WIN) checkNotifyStatus();
    else if (IS_MAC) { $("notifStatus").className = "notif-status"; $("notifStatus").textContent = "No Mac, a primeira notificação pode pedir permissão. Se não aparecer, veja Ajustes do Sistema → Notificações → Editor de Scripts."; }
  });
  $("testNotify").addEventListener("click", async function () {
    $("testNotify").disabled = true;
    await notify("Missão cumprida!", "Teste do Grand Tracker Auto: as notificações estão funcionando.", true);
    await checkNotifyStatus();
    $("testNotify").disabled = false;
  });

  renderQueue();
  if (load("seen", "") !== INFO.version) { save("seen", INFO.version); setTimeout(openNotes, 600); }
  if ($("optAutoUpd").checked) setTimeout(function () { checkUpdate(true); }, 1500);
})();
