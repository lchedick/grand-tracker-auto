#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
GTA - Grand Tracker Auto - motor de rastreamento.

Analisa um trecho de video, encontra o assunto (a pessoa em cena) e calcula o
movimento de "camera" (eixo X e, se pedido, eixo Y) para enquadrar o assunto numa
sequencia de qualquer formato (9:16, 16:9, 4:5, 1:1...).

Desde a v1.2.0 o rastreador sabe QUEM e o assunto, nao so ONDE ele estava:
  - monta uma "assinatura" (cores da roupa, brilho, tamanho e rosto) do alvo;
  - a cada quadro segue quem mais combina com a assinatura;
  - quando alguem passa na frente ou o alvo some, segura a camera parada
    (estados: ok = seguindo, d = em duvida, l = perdido) em vez de trocar de pessoa.

Saida: JSON com keyframes (tempo relativo ao inicio do trecho) e os trechos de
cada estado (mapa de confianca).

Uso:
  python rastreador.py --video arquivo.mp4 --start 0 --end 60 --out keys.json
  python rastreador.py --snapshot --video arquivo.mp4 --at 12.5 --out quadro.json --thumb quadro.jpg
Opcoes uteis:
  --modo rosto|operador   --deadzone 0.04   --suavidade 1.0   --qualidade normal
  --alvo-t 12.5 --alvo-box 0.41,0.20,0.12,0.70   (alvo escolhido; caixa normalizada 0..1)
  --ignorar "0.70,0.30,0.20,0.60;..."           (areas para ignorar, normalizadas)
  --rosto duvida|sempre   (quando comparar rostos)
  --zoom 1.5  --vertical  --altura 0.1
  --preview saida.mp4  (renderiza uma previa, para teste)
"""
import argparse
import json
import math
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
MODELS = os.path.join(HERE, "models")


def log(msg):
    print(msg, flush=True)


# ---------------------------------------------------------------- detectores
class PersonDetector:
    """YOLOX-nano (COCO), classe 0 = pessoa."""

    def __init__(self, size=416):
        self.size = size
        self.net = cv2.dnn.readNetFromONNX(os.path.join(MODELS, "yolox_nano.onnx"))
        grids, strides = [], []
        for s in (8, 16, 32):
            g = size // s
            yv, xv = np.meshgrid(np.arange(g), np.arange(g), indexing="ij")
            grids.append(np.stack((xv, yv), 2).reshape(-1, 2))
            strides.append(np.full((g * g, 1), s))
        self.grids = np.concatenate(grids, 0).astype(np.float32)
        self.strides = np.concatenate(strides, 0).astype(np.float32)

    def detect(self, img, thr=0.35):
        h, w = img.shape[:2]
        S = self.size
        r = min(S / w, S / h)
        rs = cv2.resize(img, (int(w * r), int(h * r)))
        pad = np.full((S, S, 3), 114, np.uint8)
        pad[: rs.shape[0], : rs.shape[1]] = rs
        self.net.setInput(cv2.dnn.blobFromImage(pad, 1.0, (S, S), swapRB=False))
        out = self.net.forward()[0]
        xy = (out[:, :2] + self.grids) * self.strides
        wh = np.exp(out[:, 2:4]) * self.strides
        score = out[:, 4] * out[:, 5]  # obj * classe pessoa
        keep = score > thr
        if not keep.any():
            return []
        xy, wh, score = xy[keep], wh[keep], score[keep]
        boxes = np.concatenate([xy - wh / 2, wh], 1) / r
        idx = cv2.dnn.NMSBoxes(boxes.tolist(), score.tolist(), thr, 0.45)
        res = []
        for i in np.array(idx).flatten():
            x, y, bw, bh = boxes[i]
            res.append((float(x), float(y), float(bw), float(bh), float(score[i])))
        return res


class FaceDetector:
    """YuNet (OpenCV). Devolve a linha completa (caixa + 5 pontos + nota) em pixels da imagem."""

    def __init__(self, width=640):
        self.width = width
        self.det = cv2.FaceDetectorYN.create(
            os.path.join(MODELS, "yunet.onnx"), "", (width, width), 0.6, 0.3, 50
        )

    def detect(self, img):
        h, w = img.shape[:2]
        s = float(self.width) / w
        small = cv2.resize(img, (self.width, int(round(h * s))))
        self.det.setInputSize((small.shape[1], small.shape[0]))
        _, faces = self.det.detect(small)
        if faces is None:
            return []
        out = []
        for f in faces:
            row = np.array(f, np.float32).copy()
            row[:14] /= s
            out.append(row)
        return out


class FaceEmbedder:
    """SFace (OpenCV): transforma um rosto num vetor; rostos da mesma pessoa ficam parecidos."""

    def __init__(self):
        self.rec = None
        p = os.path.join(MODELS, "sface.onnx")
        if os.path.exists(p):
            try:
                self.rec = cv2.FaceRecognizerSF.create(p, "")
            except Exception as e:  # OpenCV antigo: segue sem comparar rostos
                log("Aviso: comparação de rostos indisponível (%s)" % str(e).splitlines()[0])

    def embed(self, img, row):
        if self.rec is None or row is None:
            return None
        if row[2] < 32 or row[3] < 32:  # rosto pequeno demais: o vetor nao e confiavel
            return None
        try:
            crop = self.rec.alignCrop(img, row.reshape(1, -1))
            f = self.rec.feature(crop).flatten().astype(np.float32)
            n = np.linalg.norm(f)
            return f / n if n > 0 else None
        except Exception:
            return None


# ---------------------------------------------------------------- aparencia
def _hist(img, x0, y0, x1, y1):
    H, W = img.shape[:2]
    x0, y0 = max(0, int(x0)), max(0, int(y0))
    x1, y1 = min(W, int(x1)), min(H, int(y1))
    if x1 - x0 < 4 or y1 - y0 < 4:
        return None, None
    roi = img[y0:y1, x0:x1]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    hs = cv2.calcHist([hsv], [0, 1], None, [16, 8], [0, 180, 0, 256])
    v = cv2.calcHist([hsv], [2], None, [8], [0, 256])
    cv2.normalize(hs, hs, 1, 0, cv2.NORM_L1)
    cv2.normalize(v, v, 1, 0, cv2.NORM_L1)
    return np.concatenate([hs.flatten() * 0.7, v.flatten() * 0.3]).astype(np.float32), float(hsv[..., 2].mean())


def features(img, box):
    """Assinatura de aparencia de uma pessoa (caixa x, y, w, h em pixels)."""
    x, y, w, h = box[:4]
    torso, bright = _hist(img, x + w * 0.2, y + h * 0.2, x + w * 0.8, y + h * 0.6)
    head, _ = _hist(img, x + w * 0.25, y, x + w * 0.75, y + h * 0.2)
    if torso is None:
        return None
    return {"torso": torso, "head": head, "bright": bright, "h": h}


def _bhat(a, b):
    if a is None or b is None:
        return None
    return 1.0 - float(cv2.compareHist(a, b, cv2.HISTCMP_BHATTACHARYYA))


def app_sim(f, sig):
    """0..1: o quanto a pessoa se parece com a assinatura (sem rosto)."""
    if f is None or sig is None:
        return 0.0
    t = _bhat(f["torso"], sig["torso"]) or 0.0
    hd = _bhat(f["head"], sig["head"])
    br = 1.0 - min(1.0, abs(f["bright"] - sig["bright"]) / 70.0)
    if hd is None:
        return 0.65 * t + 0.35 * br
    return 0.5 * t + 0.2 * hd + 0.3 * br


def face_sim(e, sig):
    if e is None or sig is None or sig.get("emb") is None:
        return None
    cos = float(np.dot(e, sig["emb"]))
    # SFace: ~0.36 ja indica a mesma pessoa; abaixo de ~0.15 e outra pessoa
    return float(min(1.0, max(0.0, (cos - 0.12) / 0.38)))


def blend_sig(sig, f, a):
    """Atualiza a assinatura devagar (luz muda ao longo da pregacao)."""
    out = dict(sig)
    out["torso"] = (sig["torso"] * (1 - a) + f["torso"] * a).astype(np.float32)
    if sig.get("head") is not None and f.get("head") is not None:
        out["head"] = (sig["head"] * (1 - a) + f["head"] * a).astype(np.float32)
    out["bright"] = sig["bright"] * (1 - a) + f["bright"] * a
    out["h"] = sig["h"] * (1 - a) + f["h"] * a
    return out


# ---------------------------------------------------------------- analise
# qualidade: quadros analisados por segundo, tamanho da imagem nos detectores
# e altura minima (fracao do quadro) para considerar uma pessoa
QUALITY = {
    "rapida":  {"fps": 5.0,  "person": 416, "face": 640, "min_h": 0.25},
    "normal":  {"fps": 10.0, "person": 416, "face": 640, "min_h": 0.25},
    "precisa": {"fps": 15.0, "person": 640, "face": 960, "min_h": 0.12},
}


def in_zones(cx, cy, zones):
    for zx, zy, zw, zh in zones:
        if zx <= cx <= zx + zw and zy <= cy <= zy + zh:
            return True
    return False


def face_in(box, F):
    x, y, w, h = box[:4]
    best = None
    for f in F:
        cx, cy = f[0] + f[2] / 2, f[1] + f[3] / 2
        if x <= cx <= x + w and y - h * 0.1 <= cy <= y + h * 0.5:
            if best is None or f[2] * f[3] > best[2] * best[3]:
                best = f
    return best


def candidates(img, persons, faces, min_h, zones, embedder=None, embed_all=False):
    """Pessoas do quadro: caixa, rosto, aparencia (e vetor do rosto, se pedido)."""
    H, W = img.shape[:2]
    P = [p for p in persons.detect(img) if p[3] > H * min_h]
    F = faces.detect(img)
    out, used = [], set()
    for p in P:
        cx, cy = (p[0] + p[2] / 2) / W, (p[1] + p[3] / 2) / H
        if in_zones(cx, cy, zones):
            continue
        f = face_in(p, F)
        if f is not None:
            used.add(id(f))
        out.append({"box": p[:4], "face": f, "feat": features(img, p), "emb": None})
    # rosto sem corpo detectado (plano fechado): vira um candidato com caixa estimada
    for f in F:
        if id(f) in used or f[3] < H * 0.06:
            continue
        bw, bh = f[2] * 3.0, f[3] * 6.0
        box = (f[0] + f[2] / 2 - bw / 2, f[1] - f[3] * 0.4, bw, bh)
        cx, cy = (f[0] + f[2] / 2) / W, (f[1] + f[3] / 2) / H
        if in_zones(cx, cy, zones):
            continue
        if any(o["box"][0] <= f[0] + f[2] / 2 <= o["box"][0] + o["box"][2] for o in out):
            continue
        out.append({"box": box, "face": f, "feat": features(img, box), "emb": None, "faceonly": True})
    if embedder is not None and embed_all:
        for c in out:
            c["emb"] = embedder.embed(img, c["face"])
    return out


def head_xy(c):
    """Ponto a enquadrar: centro do rosto (ou estimativa da cabeca pela caixa)."""
    x, y, w, h = c["box"]
    if c["face"] is not None:
        f = c["face"]
        return f[0] + f[2] / 2, f[1] + f[3] / 2, True
    return x + w / 2, y + h * 0.11, False


def analyze(video, start, end, q, zones, embedder, embed_all, progress=True):
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise SystemExit("ERRO: não consegui abrir o vídeo: " + video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    total = cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps
    if end is None or end <= 0 or end > total:
        end = total
    if start > 0:
        cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000.0)

    persons, faces = PersonDetector(q["person"]), FaceDetector(q["face"])
    step = max(1, int(round(fps / q["fps"])))
    n_frames = int((end - start) * fps)
    zpx = [(zx, zy, zw, zh) for zx, zy, zw, zh in zones]

    samples = []
    fi = 0
    while fi < n_frames:
        ok = cap.grab()
        if not ok:
            break
        if fi % step == 0:
            ok, img = cap.retrieve()
            if not ok:
                break
            cands = candidates(img, persons, faces, q["min_h"], zpx, embedder, embed_all)
            samples.append({"t": fi / fps, "fi": fi, "c": cands})
            if progress and len(samples) % 10 == 0:
                log("PROGRESS %.3f" % (0.85 * min(1.0, fi / max(1, n_frames))))
        fi += 1
    cap.release()
    return samples, W, H, fps, start, end, (persons, faces)


def read_frame(video, t):
    cap = cv2.VideoCapture(video)
    if not cap.isOpened():
        raise SystemExit("ERRO: não consegui abrir o vídeo: " + video)
    cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, t) * 1000.0)
    ok, img = cap.read()
    cap.release()
    if not ok:
        raise SystemExit("ERRO: não consegui ler o quadro em %.2fs." % t)
    return img


def iou_over(a, b):
    """Quanto da caixa a esta coberta pela caixa b (0..1)."""
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix = max(0.0, min(ax + aw, bx + bw) - max(ax, bx))
    iy = max(0.0, min(ay + ah, by + bh) - max(ay, by))
    return ix * iy / max(1.0, aw * ah)


def build_signature(video, t, box_norm, q, zones, embedder):
    """Assinatura do alvo escolhido no painel (quadro em t, caixa normalizada)."""
    img = read_frame(video, t)
    H, W = img.shape[:2]
    persons, faces = PersonDetector(q["person"]), FaceDetector(q["face"])
    cands = candidates(img, persons, faces, 0.05, [], embedder, True)
    bx = (box_norm[0] * W, box_norm[1] * H, box_norm[2] * W, box_norm[3] * H)
    best, bs = None, 0.0
    for c in cands:
        s = iou_over(bx, c["box"]) + iou_over(c["box"], bx)
        if s > bs:
            best, bs = c, s
    if best is None or bs < 0.3:
        # caixa escolhida sem deteccao correspondente: usa a propria caixa
        F = faces.detect(img)
        f = face_in(bx, F)
        best = {"box": bx, "face": f, "feat": features(img, bx), "emb": embedder.embed(img, f)}
    if best["feat"] is None:
        raise SystemExit("ERRO: não consegui ler o alvo escolhido. Escolha o alvo de novo.")
    sig = dict(best["feat"])
    sig["emb"] = best["emb"]
    return sig


# ---------------------------------------------------------------- quem e o alvo
# limiar de "parecido" acompanha a nota tipica do proprio alvo (a luz muda);
# o que mais separa o alvo dos outros e a diferenca (MARGIN) para o segundo colocado
T_MIN, T_LOST, MARGIN, REACQ = 0.40, 0.30, 0.10, 3


def score(c, sig, sig0, use_face=True):
    a = max(app_sim(c["feat"], sig0), app_sim(c["feat"], sig) * 0.97)
    fs = face_sim(c.get("emb"), sig0) if use_face else None
    if fs is not None:
        # o rosto desempata: confirma quem combina e derruba quem nao combina,
        # mas um rosto de perfil (nota baixa) nao apaga uma aparencia boa
        return float(min(1.0, max(0.0, a + 0.5 * (fs - 0.5)))), a, fs
    return a, a, None


def same_person(o, best, sig0):
    """Caixa menor quase toda dentro da caixa do alvo, alinhada com ele (mesmo centro e mesmo
    topo, ou mesma roupa): e o proprio alvo detectado duas vezes (ex.: so o tronco)."""
    ob, bb = o["box"], best["box"]
    if iou_over(ob, bb) < 0.7:
        return False
    aligned = abs((ob[0] + ob[2] / 2) - (bb[0] + bb[2] / 2)) < bb[2] * 0.3 and abs(ob[1] - bb[1]) < bb[3] * 0.12
    return aligned or app_sim(o["feat"], sig0) > 0.6


def assign_dir(samples, order, sig0, start_c, W, sr):
    """Percorre os quadros numa direcao a partir do quadro-ancora.
    Devolve {indice: (candidato ou None, estado)}."""
    res = {}
    sig = dict(sig0)
    last = start_c
    last_t = samples[order[0]]["t"]
    pend, pend_n = None, 0
    held = False
    held_n = 0
    typ = 0.8
    for idx in order:
        s = samples[idx]
        cands = s["c"]
        if not cands:
            res[idx] = (None, "l")
            held, pend, pend_n = True, None, 0
            held_n += 1
            continue
        dt = abs(s["t"] - last_t)
        lx = last["box"][0] + last["box"][2] / 2 if last else None
        scored = []
        for c in cands:
            tot, a, fs = score(c, sig, sig0)
            cx = c["box"][0] + c["box"][2] / 2
            if lx is not None:
                dist = abs(cx - lx) / W
                allowed = min(0.65, 0.12 + 0.35 * dt)
                pen = 0.45 * dist + (0.25 if dist > allowed else 0.0)
            else:
                pen = 0.0
            scored.append((tot - pen, tot, c))
        scored.sort(key=lambda z: -z[0])
        best_adj, best_tot, best = scored[0]
        second = scored[1][0] if len(scored) > 1 else -1.0
        # alguem encostou / passou na frente do alvo?
        # (uma caixa menor quase toda dentro e com a mesma roupa e o proprio alvo detectado duas vezes)
        covered = any(iou_over(best["box"], o[2]["box"]) > 0.18 and not same_person(o[2], best, sig0)
                      for o in scored[1:])
        thr = max(T_MIN, 0.72 * typ)
        if len(scored) == 1:
            thr = max(thr, 0.48)
        clear = best_tot >= thr and (best_adj - second) >= MARGIN and not covered
        if not held and clear:
            res[idx] = (best, "o")
        elif held and clear and held_n <= 3 and lx is not None and \
                abs(best["box"][0] + best["box"][2] / 2 - lx) < W * 0.06:
            # falha rapida do detector (1 a 3 quadros) e o alvo continua no mesmo lugar: segue direto
            res[idx] = (best, "o")
            held, pend, pend_n = False, None, 0
        elif held:
            # so volta a seguir depois de alguns quadros seguidos com alguem parecido
            if clear:
                same = pend is not None and abs((pend["box"][0] + pend["box"][2] / 2) -
                                                (best["box"][0] + best["box"][2] / 2)) < W * 0.1
                pend_n = pend_n + 1 if same else 1
                pend = best
                if pend_n >= REACQ:
                    res[idx] = (best, "o")
                    held, pend, pend_n = False, None, 0
                else:
                    res[idx] = (None, "d" if best_tot >= T_LOST else "l")
            else:
                pend, pend_n = None, 0
                res[idx] = (None, "d" if best_tot >= T_LOST else "l")
        else:
            held = True
            res[idx] = (None, "d" if best_tot >= T_LOST else "l")
        c, st = res[idx]
        if st == "o":
            held_n = 0
        elif held:
            held_n += 1
        if st == "o":
            last, last_t = c, s["t"]
            typ = 0.92 * typ + 0.08 * best_tot
            if best_tot > 0.72 and not covered and c["feat"] is not None and second < best_adj - 0.2:
                sig = blend_sig(sig, c["feat"], 0.03)
    return res


def assign(samples, sig0, anchor, anchor_c, W, sr):
    n = len(samples)
    fwd = assign_dir(samples, list(range(anchor, n)), sig0, anchor_c, W, sr)
    bwd = assign_dir(samples, list(range(anchor, -1, -1)), sig0, anchor_c, W, sr)
    out = []
    for i in range(n):
        out.append(fwd[i] if i >= anchor else bwd[i])
    if anchor_c is not None:
        out[anchor] = (anchor_c, "o")
    return out


def pick_anchor(samples, sig0):
    """Quadro do trecho em que alguem mais se parece com o alvo."""
    best = (None, None, -1.0)
    for i, s in enumerate(samples):
        for c in s["c"]:
            tot, a, fs = score(c, sig0, sig0)
            others = [o for o in s["c"] if o is not c]
            if any(iou_over(c["box"], o["box"]) > 0.18 for o in others):
                tot -= 0.2
            if tot > best[2]:
                best = (i, c, tot)
    return best


def auto_signature(samples):
    """Sem alvo escolhido: o assunto e a maior pessoa no inicio do trecho."""
    n = len(samples)
    lim = max(1, min(n, int(n * 0.1) + 1, 30))
    best = (None, None, 0.0)
    for i in range(n):
        if i >= lim and best[1] is not None:
            break
        for c in samples[i]["c"]:
            if c["feat"] is None:
                continue
            a = c["box"][2] * c["box"][3] * (1.15 if c["face"] is not None else 1.0)
            if a > best[2]:
                best = (i, c, a)
    if best[1] is None:
        return None, None, None
    sig = dict(best[1]["feat"])
    sig["emb"] = best[1].get("emb")
    return sig, best[0], best[1]


def face_pass(video, samples, idxs, embedder, start_frame):
    """Le de novo so os quadros em duvida e calcula o vetor dos rostos."""
    if embedder.rec is None or not idxs:
        return 0
    cap = cv2.VideoCapture(video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    by_fi = {}
    for i in idxs:
        by_fi.setdefault(samples[i]["fi"], []).append(i)
    pos, done = None, 0
    for fi in sorted(by_fi):
        target = start_frame + fi
        if pos is None or target < pos or target - pos > fps * 2:
            cap.set(cv2.CAP_PROP_POS_FRAMES, target)
            pos = target
        while pos < target:
            cap.grab()
            pos += 1
        ok, img = cap.read()
        pos += 1
        if not ok:
            continue
        for i in by_fi[fi]:
            for c in samples[i]["c"]:
                if c["emb"] is None and c["face"] is not None:
                    c["emb"] = embedder.embed(img, c["face"])
                    done += 1
    cap.release()
    return done


def doubt_indices(samples, assignment, sig, W):
    """Quadros onde vale comparar rostos: estado nao-ok ou disputa apertada."""
    idxs = set()
    n = len(samples)
    for i, (c, st) in enumerate(assignment):
        if not samples[i]["c"]:
            continue
        if st != "o" or len(samples[i]["c"]) > 1 and _tight(samples[i]["c"], sig):
            for j in range(max(0, i - 2), min(n, i + 3)):
                idxs.add(j)
    return sorted(idxs)


def _tight(cands, sig):
    sc = sorted((app_sim(c["feat"], sig) for c in cands), reverse=True)
    return len(sc) > 1 and sc[0] - sc[1] < 0.15


def segments(times, states, end_t):
    segs = []
    for i, st in enumerate(states):
        t0 = times[i]
        t1 = times[i + 1] if i + 1 < len(times) else end_t
        if segs and segs[-1][2] == st:
            segs[-1][1] = t1
        else:
            segs.append([t0, t1, st])
    return [[round(a, 2), round(b, 2), s] for a, b, s in segs]


def check_spans(segs, min_len=0.5, gap=1.0):
    """Trechos para conferir (duvida/perdido), juntando pedacos proximos."""
    out = []
    for a, b, s in segs:
        if s == "o":
            continue
        if out and a - out[-1][1] <= gap:
            out[-1][1] = b
        else:
            out.append([a, b])
    return [[round(a, 2), round(b, 2)] for a, b in out if b - a >= min_len]


def hold_fill(vals, states, sr, ramp=0.8):
    """Trecho sem certeza: camera parada no ultimo valor bom; quando o alvo volta,
    um pan suave (ease) ate ele em vez de um pulo."""
    v = np.array(vals, float)
    n = len(v)
    good = np.array([s == "o" for s in states]) & ~np.isnan(v)
    if not good.any():
        return None
    first = int(np.argmax(good))
    out = np.empty(n)
    out[:first] = v[first]
    cur = v[first]
    r = max(1, int(ramp * sr))
    i = first
    while i < n:
        if good[i]:
            if i > first and not good[i - 1] and abs(v[i] - cur) > 1e-6:
                # volta do alvo: rampa de r amostras
                held = cur
                for k in range(r):
                    j = i + k
                    if j >= n:
                        break
                    u = (k + 1) / float(r)
                    u = u * u * (3 - 2 * u)
                    tgt = v[j] if good[j] else held
                    out[j] = held + (tgt - held) * u
                cur = out[min(n - 1, i + r - 1)]
                i += r
                continue
            cur = v[i]
            out[i] = cur
        else:
            out[i] = cur
        i += 1
    return out


def smooth_track(x, sr):
    """Mediana (remove picos) + gaussiana leve."""
    n = len(x)
    k = max(1, int(sr * 0.5)) | 1
    pad = np.pad(x, k // 2, mode="edge")
    x = np.array([np.median(pad[i: i + k]) for i in range(n)])
    sig = max(1.0, sr * 0.25)
    return gauss(x, sig)


# ---------------------------------------------------------------- camera
def fill_and_smooth(xs, sr):
    n = len(xs)
    idx = np.arange(n)
    good = ~np.isnan(xs)
    if not good.any():
        return None
    x = np.interp(idx, idx[good], xs[good])
    # mediana (remove picos) + gaussiana leve
    k = max(1, int(sr * 0.5)) | 1
    pad = np.pad(x, k // 2, mode="edge")
    x = np.array([np.median(pad[i : i + k]) for i in range(n)])
    sig = max(1.0, sr * 0.25)
    r = int(sig * 3)
    g = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
    g /= g.sum()
    x = np.convolve(np.pad(x, r, mode="edge"), g, mode="valid")
    return x


def gauss(x, sig):
    r = int(sig * 3) + 1
    g = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
    g /= g.sum()
    return np.convolve(np.pad(x, r, mode="edge"), g, mode="valid")


def camera_path(t, x, W, crop_w, deadzone=0.15, suavidade=1.0):
    """Camera operador: fica parada enquanto ele balanca/gesticula perto
    do mesmo lugar; quando ele realmente muda de lugar (ou chega perto da
    borda), faz um pan suave ate recentraliza-lo."""
    n = len(t)
    sr = 1.0 / np.median(np.diff(t)) if n > 1 else 10.0
    lo, hi = crop_w / 2.0, W - crop_w / 2.0
    clamp = lambda v: float(min(hi, max(lo, v)))
    dz = deadzone * crop_w                 # tolerancia da posicao "media"
    edge = 0.62 * crop_w / 2               # cabeca chegando perto da borda
    xs = gauss(x, 1.0 * sr)                # posicao media (ignora balanco)
    confirm = max(1, int(0.5 * sr))
    settle_w = max(2, int(0.8 * sr))
    vthr = crop_w * 0.10                   # px/s abaixo disso = "parou"
    max_pan = int(6.0 * sr)
    min_hold = 1.2

    c = clamp(xs[0])
    keys = [[0.0, c]]
    i = 0
    while i < n:
        urgent = abs(x[i] - c) > edge
        if abs(xs[i] - c) <= dz and not urgent:
            i += 1
            continue
        if not urgent:
            j = i
            while j < n and abs(xs[j] - c) > dz and j - i < confirm:
                j += 1
            if j - i < confirm and j < n:  # saiu so por um instante
                i = j
                continue
        if not urgent and t[i] - keys[-1][0] < min_hold:
            i += 1
            continue
        # onde ele vai parar?
        k = i
        while k < n - 1 and k - i < max_pan:
            k2 = min(n - 1, k + settle_w)
            v = abs(xs[k2] - xs[k]) / max(1e-6, t[k2] - t[k])
            if v < vthr:
                break
            k += 1
        k2 = min(n, k + settle_w)
        target = clamp(float(np.mean(xs[k:k2])))
        dist = abs(target - c)
        if dist < dz * 0.4:
            i = k + 1
            continue
        start = max(keys[-1][0], t[i] - 0.4)
        min_dur = min(3.0, max(1.0, dist / (crop_w * 0.6))) * suavidade
        if urgent:
            min_dur = min(min_dur, 0.8)
        end = max(t[k] + 0.2, start + min_dur)
        if keys[-1][0] < start - 1e-3:
            keys.append([float(start), c])
        else:
            keys[-1][1] = c
        keys.append([float(end), target])
        c = target
        i = int(np.searchsorted(t, end))
    if keys[-1][0] < t[-1] - 1e-3:
        keys.append([float(t[-1]), c])
    return keys


def rdp(pts, tol):
    """Simplifica a curva mantendo so os keyframes necessarios."""
    pts = np.asarray(pts, float)
    if len(pts) < 3:
        return pts.tolist()
    keep = np.zeros(len(pts), bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        ta, va = pts[a]
        tb, vb = pts[b]
        seg = pts[a + 1 : b]
        interp = va + (vb - va) * (seg[:, 0] - ta) / max(1e-9, tb - ta)
        err = np.abs(seg[:, 1] - interp)
        m = int(np.argmax(err))
        if err[m] > tol:
            keep[a + 1 + m] = True
            stack += [(a, a + 1 + m), (a + 1 + m, b)]
    return pts[keep].tolist()


def follow_path(t, x, W, crop_w, deadzone=0.04, suavidade=1.0):
    """Segue o rosto continuamente, mantendo-o no centro.
    Zona morta pequena tira o tremido; a suavizacao e feita olhando
    para frente e para tras no tempo, entao a camera nao atrasa."""
    n = len(t)
    sr = 1.0 / np.median(np.diff(t)) if n > 1 else 10.0
    lo, hi = crop_w / 2.0, W - crop_w / 2.0
    dz = deadzone * crop_w
    c = np.empty(n)
    cur = x[0]
    for i in range(n):
        if x[i] - cur > dz:
            cur = x[i] - dz
        elif cur - x[i] > dz:
            cur = x[i] + dz
        c[i] = cur
    # hysteresis desloca o rosto ate dz do centro; corrige metade disso
    c = 0.5 * c + 0.5 * x
    c = gauss(c, max(1.0, 0.45 * suavidade * sr))
    c = np.clip(c, lo, hi)
    tol = max(1.0, crop_w * 0.003)
    keys = rdp(np.stack([t, c], 1), tol)
    return [[float(a), float(b)] for a, b in keys]


def ease(u):
    return u * u * (3 - 2 * u)


def cam_at(keys, tt, smooth=True):
    if tt <= keys[0][0]:
        return keys[0][1]
    for (t0, v0), (t1, v1) in zip(keys, keys[1:]):
        if tt <= t1:
            if t1 - t0 < 1e-6:
                return v1
            u = (tt - t0) / (t1 - t0)
            return v0 + (v1 - v0) * (ease(u) if smooth else u)
    return keys[-1][1]



# ---------------------------------------------------------------- previa
def render_preview(video, start, end, kx, ky, W, H, crop_w, crop_h, out, smooth=True):
    import subprocess

    cap = cv2.VideoCapture(video)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    if start > 0:
        cap.set(cv2.CAP_PROP_POS_MSEC, start * 1000.0)
    cw, ch = int(round(crop_w)), int(round(crop_h))
    oh = 960
    ow = int(round(oh * cw / float(ch))) // 2 * 2
    tmp = out + ".noaudio.mp4"
    wr = cv2.VideoWriter(tmp, cv2.VideoWriter_fourcc(*"mp4v"), fps, (ow, oh))
    n = int((end - start) * fps)
    for fi in range(n):
        ok, img = cap.read()
        if not ok:
            break
        tt = fi / fps
        cx = cam_at(kx, tt, smooth)
        cy = cam_at(ky, tt, smooth) if ky else H / 2.0
        x0 = max(0, min(W - cw, int(round(cx - cw / 2))))
        y0 = max(0, min(H - ch, int(round(cy - ch / 2))))
        crop = img[y0: y0 + ch, x0: x0 + cw]
        wr.write(cv2.resize(crop, (ow, oh), interpolation=cv2.INTER_AREA))
    wr.release()
    cap.release()
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-i", tmp, "-ss", str(start), "-t", str(end - start),
         "-i", video, "-map", "0:v", "-map", "1:a?", "-c:v", "libx264", "-crf", "23",
         "-preset", "veryfast", "-c:a", "aac", "-shortest", out],
        check=True,
    )
    os.remove(tmp)


# ---------------------------------------------------------------- quadro para o painel
def snapshot(a):
    """Quadro em --at com as pessoas detectadas (caixas normalizadas) e um JPG para o painel."""
    img = read_frame(a.video, a.at)
    H, W = img.shape[:2]
    q = QUALITY["precisa"]
    persons, faces = PersonDetector(q["person"]), FaceDetector(q["face"])
    P = [p for p in persons.detect(img, 0.3) if p[3] > H * 0.08]
    F = faces.detect(img)
    people = []
    for p in P:
        f = face_in(p, F)
        item = {"box": [round(float(p[0]) / W, 4), round(float(p[1]) / H, 4), round(float(p[2]) / W, 4),
                        round(float(p[3]) / H, 4)], "score": round(float(p[4]), 3)}
        if f is not None:
            item["face"] = [round(float(f[0]) / W, 4), round(float(f[1]) / H, 4), round(float(f[2]) / W, 4),
                            round(float(f[3]) / H, 4)]
        people.append(item)
    people.sort(key=lambda it: it["box"][0])
    if a.thumb:
        tw = 960
        small = cv2.resize(img, (tw, int(round(H * tw / float(W)))), interpolation=cv2.INTER_AREA)
        cv2.imwrite(a.thumb, small, [cv2.IMWRITE_JPEG_QUALITY, 85])
    with open(a.out, "w", encoding="utf-8") as fh:
        json.dump({"width": W, "height": H, "t": a.at, "people": people}, fh)
    log("OK %d pessoas" % len(people))


# ---------------------------------------------------------------- main
def parse_box(s):
    v = [float(x) for x in s.split(",")]
    if len(v) != 4:
        raise SystemExit("ERRO: caixa inválida: " + s)
    return v


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", required=True)
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=0.0)
    ap.add_argument("--out", required=True)
    ap.add_argument("--modo", choices=["rosto", "operador"], default="rosto")
    ap.add_argument("--deadzone", type=float, default=-1,
                    help="padrao: 0.04 (rosto) ou 0.15 (operador)")
    ap.add_argument("--suavidade", type=float, default=1.0)
    ap.add_argument("--qualidade", choices=list(QUALITY), default="normal")
    ap.add_argument("--posicao", type=float, default=0.0,
                    help="posicao do rosto: -0.3 (esquerda) .. 0 (centro) .. 0.3 (direita), fracao do quadro")
    ap.add_argument("--orig-video", default="",
                    help="quando --video e um proxy: arquivo original (so para ler as dimensoes)")
    ap.add_argument("--preview", default="")
    ap.add_argument("--seq-w", type=float, default=1080)
    ap.add_argument("--seq-h", type=float, default=1920)
    ap.add_argument("--scale-percent", type=float, default=0,
                    help="escala atual do clipe; 0 = preencher a sequencia (vezes o zoom)")
    ap.add_argument("--zoom", type=float, default=1.0, help="multiplica a escala de preencher (1 = sem zoom)")
    ap.add_argument("--vertical", action="store_true", help="seguir tambem na altura")
    ap.add_argument("--altura", type=float, default=0.0,
                    help="altura do rosto: 0 = centro, 0.1 = 10%% acima do centro (fracao do quadro)")
    ap.add_argument("--alvo-t", type=float, default=-1, help="tempo (s, no arquivo) do quadro do alvo")
    ap.add_argument("--alvo-box", default="", help="caixa do alvo normalizada x,y,w,h")
    ap.add_argument("--ignorar", default="", help="areas para ignorar: x,y,w,h;x,y,w,h (normalizadas)")
    ap.add_argument("--rosto", choices=["duvida", "sempre"], default="duvida",
                    help="comparar rostos so nos momentos de duvida ou o tempo todo")
    ap.add_argument("--snapshot", action="store_true", help="so le um quadro (--at) e lista as pessoas")
    ap.add_argument("--at", type=float, default=0.0)
    ap.add_argument("--thumb", default="")
    a = ap.parse_args()

    if a.snapshot:
        snapshot(a)
        return

    q = QUALITY[a.qualidade]
    zones = [parse_box(z) for z in a.ignorar.split(";") if z.strip()]
    embedder = FaceEmbedder()
    sig0 = None
    if a.alvo_box and a.alvo_t >= 0:
        log("Lendo o alvo escolhido...")
        sig0 = build_signature(a.video, a.alvo_t, parse_box(a.alvo_box), q, zones, embedder)

    log("Analisando vídeo...")
    samples, W, H, fps, start, end, _ = analyze(
        a.video, a.start, a.end or None, q, zones, embedder, a.rosto == "sempre")
    if not samples or not any(s["c"] for s in samples):
        raise SystemExit("ERRO: não encontrei ninguém no vídeo.")
    times = np.array([s["t"] for s in samples])
    sr = 1.0 / np.median(np.diff(times)) if len(times) > 1 else 10.0
    start_frame = int(round(start * fps))

    # quem seguir e a partir de qual quadro
    anchor_c = None
    if sig0 is not None:
        rel = a.alvo_t - start
        if 0 <= rel <= end - start:
            anchor = int(np.argmin(np.abs(times - rel)))
            bn = parse_box(a.alvo_box)
            bx = (bn[0] * W, bn[1] * H, bn[2] * W, bn[3] * H)
            best, bs = None, 0.25
            for c in samples[anchor]["c"]:
                s_ = iou_over(bx, c["box"]) + iou_over(c["box"], bx)
                if s_ > bs:
                    best, bs = c, s_
            anchor_c = best
            if anchor_c is None:
                anchor, anchor_c, _ = pick_anchor(samples, sig0)
        else:
            anchor, anchor_c, _ = pick_anchor(samples, sig0)
        target_mode = "escolhido"
    else:
        sig0, anchor, anchor_c = auto_signature(samples)
        if sig0 is None:
            raise SystemExit("ERRO: não encontrei ninguém no vídeo.")
        target_mode = "automatico"
    if anchor is None:
        raise SystemExit("ERRO: não encontrei o alvo neste clipe.")

    assignment = assign(samples, sig0, anchor, anchor_c, W, sr)
    faces_done = 0
    if a.rosto == "duvida" and embedder.rec is not None:
        idxs = doubt_indices(samples, assignment, sig0, W)
        if idxs:
            log("Comparando rostos em %d quadros em dúvida..." % len(idxs))
            if sig0.get("emb") is None and anchor_c is not None and anchor_c.get("face") is not None:
                idxs = sorted(set(idxs) | {anchor})
            faces_done = face_pass(a.video, samples, idxs, embedder, start_frame)
            if sig0.get("emb") is None and anchor_c is not None and anchor_c.get("emb") is not None:
                sig0["emb"] = anchor_c["emb"]
            if faces_done:
                assignment = assign(samples, sig0, anchor, anchor_c, W, sr)
    log("PROGRESS 0.92")

    states = [st for _, st in assignment]
    xs, ys = [], []
    face_off_x, face_off_y = 0.0, 0.0
    for c, st in assignment:
        if c is None:
            xs.append(np.nan); ys.append(np.nan)
            continue
        hx, hy, has_face = head_xy(c)
        bx_c = c["box"][0] + c["box"][2] / 2
        if has_face:
            face_off_x = hx - bx_c
            face_off_y = (hy - c["box"][1]) / max(1.0, c["box"][3])
        else:
            hx = bx_c + face_off_x * 0.8
            if face_off_y:
                hy = c["box"][1] + face_off_y * c["box"][3]
        xs.append(hx); ys.append(hy)
    xs, ys = np.array(xs, float), np.array(ys, float)
    found = int(sum(1 for s in states if s == "o"))
    if found == 0:
        raise SystemExit("ERRO: não consegui seguir o alvo neste clipe. Escolha o alvo num momento em que ele aparece bem.")

    used_proxy = False
    if a.orig_video and os.path.abspath(a.orig_video) != os.path.abspath(a.video):
        # analise feita no proxy: converte para as coordenadas do original
        oc = cv2.VideoCapture(a.orig_video)
        W0 = int(oc.get(cv2.CAP_PROP_FRAME_WIDTH)); H0 = int(oc.get(cv2.CAP_PROP_FRAME_HEIGHT))
        oc.release()
        if W0 > 0 and H0 > 0:
            xs = xs * (W0 / float(W)); ys = ys * (H0 / float(H))
            W, H = W0, H0
            used_proxy = True

    # geometria: escala do clipe na sequencia e area visivel (px da origem)
    fill = max(a.seq_w / W, a.seq_h / H)
    if a.scale_percent > 0:
        s = a.scale_percent / 100.0
    else:
        s = fill * max(1.0, a.zoom)
    crop_w = min(W, a.seq_w / s)
    crop_h = min(H, a.seq_h / s)
    slack_x, slack_y = W - crop_w, H - crop_h
    can_x = slack_x >= 1.0
    can_y = a.vertical and slack_y >= 1.0
    if not can_x and not can_y:
        raise SystemExit("ERRO: sem espaço para mover a imagem neste formato. Aumente o Zoom em Mais opções.")

    x = hold_fill(xs, states, sr)
    x = smooth_track(x, sr)
    x_face = x
    x = x - max(-0.4, min(0.4, a.posicao)) * crop_w
    smooth = a.modo == "operador"
    if not can_x:
        kx = [[0.0, W / 2.0], [float(times[-1]), W / 2.0]]
    elif a.modo == "rosto":
        dz = 0.04 if a.deadzone < 0 else a.deadzone
        kx = follow_path(times, x, W, crop_w, dz, a.suavidade)
    else:
        dz = 0.15 if a.deadzone < 0 else a.deadzone
        kx = camera_path(times, x, W, crop_w, dz, a.suavidade)

    ky = None
    if can_y:
        y = hold_fill(ys, states, sr)
        y = smooth_track(y, sr)
        # rosto acima do centro: a camera mira abaixo do rosto
        y = y + max(-0.4, min(0.4, a.altura)) * crop_h
        if a.modo == "rosto":
            dzy = max(0.08, 0.04 if a.deadzone < 0 else a.deadzone)
            ky = follow_path(times, y, H, crop_h, dzy, a.suavidade * 2.0)
        else:
            dzy = max(0.25, 0.15 if a.deadzone < 0 else a.deadzone)
            ky = camera_path(times, y, H, crop_h, dzy, a.suavidade * 1.5)

    # junta os tempos de X e Y (o Premiere guarda X e Y no mesmo keyframe de Position)
    tset = sorted(set([round(k[0], 3) for k in kx] + ([round(k[0], 3) for k in ky] if ky else [])))

    def pos_x(cx):
        return (a.seq_w / 2.0 + (W / 2.0 - cx) * s) / a.seq_w

    def pos_y(cy):
        return (a.seq_h / 2.0 + (H / 2.0 - cy) * s) / a.seq_h

    keys = []
    for tt in tset:
        cx = cam_at(kx, tt, smooth)
        k = {"t": tt, "x": round(cx, 2), "nx": round(pos_x(cx), 6)}
        if ky:
            cy = cam_at(ky, tt, smooth)
            k["y"] = round(cy, 2)
            k["ny"] = round(pos_y(cy), 6)
        keys.append(k)

    # quanto tempo a cabeca fica perto da borda (controle de qualidade)
    cam = np.array([cam_at(kx, tt, smooth) for tt in times])
    off = np.abs(x_face - cam) / (crop_w / 2)
    segs = segments(times.tolist(), states, end - start)
    spans = check_spans(segs)
    data = {
        "video": a.video,
        "source_width": W,
        "source_height": H,
        "fps": fps,
        "start": start,
        "end": end,
        "crop_width": crop_w,
        "crop_height": crop_h,
        "detected_ratio": found / float(len(states)),
        "edge_ratio": float(np.mean(off > 0.75)),
        "scale_percent": round(s * 100.0, 3),
        "fill_percent": round(fill * 100.0, 3),
        "zoom_max_lossless": round(1.0 / fill, 3),
        "upscale": s > 1.0001,
        "vertical": bool(ky),
        "vertical_requested": bool(a.vertical),
        "horizontal": bool(can_x),
        "target": target_mode,
        "faces_compared": faces_done,
        "face_model": embedder.rec is not None,
        "modo": a.modo,
        "qualidade": a.qualidade,
        "used_proxy": used_proxy,
        "interp": 5 if smooth else 0,  # Premiere: 5 = Bezier, 0 = Linear
        "keys": keys,
        "segments": segs,
        "check": spans,
        "track": [[round(float(t_), 2), None if np.isnan(b) else round(float(b), 1), st]
                  for t_, b, st in zip(times, xs, states)],
    }
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(data, f)
    log("PROGRESS 1.0")
    log("OK %d keyframes" % len(keys))
    if a.preview and not used_proxy:
        log("Renderizando prévia...")
        render_preview(a.video, start, end, kx, ky, W, H, crop_w, crop_h, a.preview, smooth)
        log("Prévia: " + a.preview)


if __name__ == "__main__":
    main()
