// GTA • Grand Tracker Auto — lado Premiere (ExtendScript)

function gta_str(v) {
    if (v === null || v === undefined) return "null";
    if (typeof v === "number") return isFinite(v) ? String(v) : "null";
    if (typeof v === "boolean") return String(v);
    if (typeof v === "string") {
        return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
            .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
    }
    var parts = [], k;
    if (v instanceof Array) {
        for (k = 0; k < v.length; k++) parts.push(gta_str(v[k]));
        return "[" + parts.join(",") + "]";
    }
    for (k in v) parts.push(gta_str(k) + ":" + gta_str(v[k]));
    return "{" + parts.join(",") + "}";
}

function gta_err(msg) { return gta_str({ error: msg }); }

function gta_findSequence(id) {
    var s = app.project.activeSequence;
    if (s && s.sequenceID === id) return s;
    for (var i = 0; i < app.project.sequences.numSequences; i++) {
        if (app.project.sequences[i].sequenceID === id) return app.project.sequences[i];
    }
    return null;
}

function gta_findClip(seq, id) {
    for (var i = 0; i < seq.videoTracks.numTracks; i++) {
        var tr = seq.videoTracks[i];
        for (var j = 0; j < tr.clips.numItems; j++) {
            if (tr.clips[j].nodeId === id) return tr.clips[j];
        }
    }
    return null;
}

function gta_motion(clip) {
    for (var i = 0; i < clip.components.numItems; i++) {
        var c = clip.components[i];
        if (c.matchName === "AE.ADBE Motion" || c.displayName === "Motion" || c.displayName === "Movimento")
            return c;
    }
    return null;
}

function gta_selectedVideo(seq) {
    var sel = seq.getSelection(), out = [];
    for (var i = 0; i < sel.length; i++) {
        if (sel[i].mediaType === "Video") out.push(sel[i]);
    }
    // ordena pela posicao na timeline
    out.sort(function (a, b) { return a.start.seconds - b.start.seconds; });
    return out;
}

// Resolucao do arquivo (metadado "Video Info" do projeto, ex.: "3840 x 2160 (1,0)")
function gta_mediaSize(pi) {
    try {
        var md = String(pi.getProjectMetadata());
        var m = /VideoInfo>([^<]*)</.exec(md);
        if (!m) return null;
        var r = /(\d+)\s*x\s*(\d+)/.exec(m[1]);
        if (!r) return null;
        return [Number(r[1]), Number(r[2])];
    } catch (e) { return null; }
}

// Lista os clipes de video selecionados, com o motivo quando nao da pra trackear
function gta_getSelectedClips() {
    try {
        var seq = app.project.activeSequence;
        if (!seq) return gta_err("Abra a sequ\u00eancia na timeline.");
        var clips = gta_selectedVideo(seq);
        if (!clips.length) return gta_err("Selecione um ou mais clipes de v\u00eddeo na timeline.");
        var list = [];
        for (var i = 0; i < clips.length; i++) {
            var c = clips[i], item = { nodeId: c.nodeId, name: c.name, skip: "" };
            try {
                var pi = c.projectItem;
                if (!pi) item.skip = "Sem item de projeto.";
                else if (pi.isSequence && pi.isSequence()) item.skip = "Clipe aninhado (nest) n\u00e3o tem arquivo de v\u00eddeo.";
                else {
                    item.path = pi.getMediaPath();
                    if (!item.path) item.skip = "Sem arquivo de v\u00eddeo (gr\u00e1fico, t\u00edtulo ou cor).";
                    try {
                        if (pi.hasProxy && pi.hasProxy()) item.proxyPath = pi.getProxyPath();
                    } catch (eP) {}
                    var res = gta_mediaSize(pi);
                    if (res) { item.srcW = res[0]; item.srcH = res[1]; }
                }
                item.inPoint = c.inPoint.seconds;
                item.outPoint = c.outPoint.seconds;
                item.start = c.start.seconds;
                item.end = c.end.seconds;
                var m = gta_motion(c);
                if (!m) item.skip = item.skip || "Clipe sem Motion.";
                else item.scale = m.properties[1].getValue();
            } catch (e) {
                item.skip = "N\u00e3o consegui ler o clipe: " + e.toString();
            }
            list.push(item);
        }
        var ph = 0;
        try { ph = seq.getPlayerPosition().seconds; } catch (eT) {}
        return gta_str({
            sequenceId: seq.sequenceID,
            seqW: Number(seq.frameSizeHorizontal),
            seqH: Number(seq.frameSizeVertical),
            playhead: ph,
            clips: list
        });
    } catch (e) {
        return gta_err("Erro ao ler a sele\u00e7\u00e3o: " + e.toString());
    }
}

// d = { sequenceId, nodeId, inPoint, setScale, scalePercent, interp, keys:[{t, nx}] }
function gta_apply(d) {
    try {
        var seq = gta_findSequence(d.sequenceId);
        if (!seq) return gta_err("A sequ\u00eancia n\u00e3o existe mais.");
        var clip = gta_findClip(seq, d.nodeId);
        if (!clip) return gta_err("O clipe n\u00e3o est\u00e1 mais na sequ\u00eancia.");
        var motion = gta_motion(clip);
        var pos = motion.properties[0];
        var scale = motion.properties[1];

        var y = 0.5;
        if (!d.setScale && !d.centerY) {
            try { y = pos.getValue()[1]; } catch (e1) {}
        } else {
            if (scale.isTimeVarying()) scale.setTimeVarying(false);
            scale.setValue(d.scalePercent, true);
        }
        if (pos.isTimeVarying()) pos.setTimeVarying(false);   // apaga keyframes antigos
        pos.setTimeVarying(true);
        for (var i = 0; i < d.keys.length; i++) {
            var tm = d.inPoint + d.keys[i].t;
            var ky = (d.keys[i].ny !== undefined && d.keys[i].ny !== null) ? d.keys[i].ny : y;
            pos.addKey(tm);
            pos.setValueAtKey(tm, [d.keys[i].nx, ky], true);
            try { pos.setInterpolationTypeAtKey(tm, d.interp, true); } catch (e2) {}
        }
        return gta_str({ ok: true, count: d.keys.length });
    } catch (e) {
        return gta_err("Erro ao criar keyframes: " + e.toString());
    }
}

// Marcadores "GTA: conferir" nos trechos em que o rastreador ficou em duvida ou perdido.
// d = { sequenceId, clipStart, clipEnd, inPoint, spans:[[t0, t1]] (relativos ao inPoint) }
// Antes apaga os marcadores do GTA que ja existiam dentro do clipe.
var GTA_MARK = "GTA: conferir";
function gta_markers(d) {
    try {
        var seq = gta_findSequence(d.sequenceId);
        if (!seq) return gta_err("A sequ\u00eancia n\u00e3o existe mais.");
        var mk = seq.markers, removed = 0, added = 0;
        var m = mk.getFirstMarker();
        while (m) {
            var next = mk.getNextMarker(m);
            try {
                var st = m.start.seconds;
                if (String(m.name).indexOf(GTA_MARK) === 0 && st >= d.clipStart - 0.01 && st <= d.clipEnd + 0.01) {
                    mk.deleteMarker(m); removed++;
                }
            } catch (e1) {}
            m = next;
        }
        for (var i = 0; i < d.spans.length; i++) {
            var a = d.clipStart + d.spans[i][0], b = d.clipStart + d.spans[i][1];
            if (b > d.clipEnd) b = d.clipEnd;
            var nm = mk.createMarker(a);
            nm.name = GTA_MARK;
            nm.comments = "O rastreador ficou em d\u00favida aqui (algu\u00e9m na frente ou o alvo saiu de cena). Confira o enquadramento.";
            try { nm.end = b; } catch (e2) {}
            try { nm.setColorByIndex(4); } catch (e3) {}   // amarelo
            added++;
        }
        return gta_str({ ok: true, added: added, removed: removed });
    } catch (e) {
        return gta_err("N\u00e3o consegui criar os marcadores: " + e.toString());
    }
}

// Leva a agulha ate um tempo da sequencia (segundos)
function gta_seek(sequenceId, seconds) {
    try {
        var seq = gta_findSequence(sequenceId);
        if (!seq) return gta_err("A sequ\u00eancia n\u00e3o existe mais.");
        if (app.project.activeSequence !== seq) { try { app.project.activeSequence = seq; } catch (e0) {} }
        var t = new Time();
        t.seconds = seconds;
        seq.setPlayerPosition(t.ticks);
        return gta_str({ ok: true });
    } catch (e) {
        return gta_err("N\u00e3o consegui mover a agulha: " + e.toString());
    }
}

// Zera o Motion (keyframes + valores padrao) de todos os clipes selecionados.
// O valor padrao e escolhido pelo nome/tipo da propriedade, para nao depender
// da ordem (que muda entre versoes do Premiere).
function gta_defaultFor(prop) {
    var name = String(prop.displayName || "");
    var cur = null;
    try { cur = prop.getValue(); } catch (e) {}
    if (/uniform/i.test(name)) return true;
    if (typeof cur === "boolean") return true;
    if (/position|posi|anchor|ancor/i.test(name)) return [0.5, 0.5];
    if (cur && typeof cur === "object" && cur.length === 2) return [0.5, 0.5];
    if (/scale|escala/i.test(name)) return 100;            // Scale / Scale Width
    return 0;                                              // Rotation, Anti-flicker, Crop
}

function gta_clearMotion() {
    try {
        var seq = app.project.activeSequence;
        if (!seq) return gta_err("Abra uma sequ\u00eancia na timeline.");
        var clips = gta_selectedVideo(seq);
        if (!clips.length) return gta_err("Selecione um ou mais clipes de v\u00eddeo na timeline.");
        var done = 0, fails = [];
        for (var i = 0; i < clips.length; i++) {
            var m = gta_motion(clips[i]);
            if (!m) { fails.push(clips[i].name); continue; }
            for (var p = 0; p < m.properties.numItems; p++) {
                var prop = m.properties[p];
                var def = gta_defaultFor(prop);
                try { if (prop.isTimeVarying()) prop.setTimeVarying(false); } catch (e1) {}
                try { prop.setValue(def, true); } catch (e2) {}
            }
            done++;
        }
        return gta_str({ ok: true, count: done, fails: fails });
    } catch (e) {
        return gta_err("Erro ao limpar Motion: " + e.toString());
    }
}

// Seleciona so este clipe na timeline e leva a agulha ate o inicio dele
function gta_selectClip(sequenceId, nodeId) {
    try {
        var seq = gta_findSequence(sequenceId);
        if (!seq) return gta_err("A sequ\u00eancia n\u00e3o existe mais.");
        var clip = gta_findClip(seq, nodeId);
        if (!clip) return gta_err("O clipe n\u00e3o est\u00e1 mais na sequ\u00eancia.");
        if (app.project.activeSequence !== seq) { try { app.project.activeSequence = seq; } catch (e0) {} }
        var sel = seq.getSelection();
        for (var i = 0; i < sel.length; i++) { try { sel[i].setSelected(false, false); } catch (e1) {} }
        clip.setSelected(true, true);
        try { seq.setPlayerPosition(clip.start.ticks); } catch (e2) {}
        return gta_str({ ok: true });
    } catch (e) {
        return gta_err("N\u00e3o consegui selecionar o clipe: " + e.toString());
    }
}

// Versao do Premiere (usado no diagnostico)
function gta_info() {
    try {
        return gta_str({ version: String(app.version), build: String(app.build || ""), project: app.project ? String(app.project.path) : "" });
    } catch (e) { return gta_err(e.toString()); }
}
