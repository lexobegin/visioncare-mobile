# Full inference pipeline

This does the following:
- Uses the **same crop preprocessing as training** (square crop, 20% padding, `INTER_AREA` resize to 224), which is the most common source of a train/deploy accuracy gap.
- Returns **REAL / FAKE / UNCERTAIN** instead of a forced binary answer.
- Can combine **several photos of one note** into a single verdict.
- Saves **annotated images** and a **CSV of results**.

```python
import argparse, csv
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
from ultralytics import YOLO

# ---------------- configuration ----------------
DET_WEIGHTS = "symbol_det.pt"
CLS_WEIGHTS = "symbol_cls.pt"
PAD = 0.20                 # must match step 5
CLS_SIZE = 224             # must match classifier imgsz
DET_CONF = 0.25
MIN_CROP_PX = 32

# Decision thresholds: tune these on the validation set (see notes below)
T_REAL = 0.90              # frame counts as "real" only above this P(real)
T_FAKE = 0.50              # note is FAKE if mean P(real) is below this
MIN_REAL_FRAMES = 1        # frames that must individually pass T_REAL
# ------------------------------------------------


@dataclass
class FrameResult:
    path: str
    status: str                 # "ok", "no_symbol", "bad_crop", "unreadable"
    p_real: float = float("nan")
    det_conf: float = float("nan")
    box: tuple = None           # x1, y1, x2, y2 in pixels


@dataclass
class NoteResult:
    verdict: str
    mean_p_real: float
    frames: list = field(default_factory=list)
    reason: str = ""


class BillChecker:
    def __init__(self, det_weights=DET_WEIGHTS, cls_weights=CLS_WEIGHTS):
        self.det = YOLO(det_weights)
        self.cls = YOLO(cls_weights)
        names = {v.lower(): k for k, v in self.cls.names.items()}
        if "real" not in names:
            raise ValueError(f"Classifier classes {self.cls.names} must include 'real'")
        self.real_idx = names["real"]

    # --- same geometry as step 5, without jitter ---
    @staticmethod
    def _square_crop(img, cx, cy, w, h, pad=PAD):
        H, W = img.shape[:2]
        side = max(w, h) * (1 + 2 * pad)
        x1, y1 = int(max(0, cx - side / 2)), int(max(0, cy - side / 2))
        x2, y2 = int(min(W, cx + side / 2)), int(min(H, cy + side / 2))
        return img[y1:y2, x1:x2], (x1, y1, x2, y2)

    def check_frame(self, path) -> FrameResult:
        img = cv2.imread(str(path))
        if img is None:
            return FrameResult(str(path), "unreadable")

        r = self.det(img, conf=DET_CONF, verbose=False)[0]
        if len(r.boxes) == 0:
            return FrameResult(str(path), "no_symbol")

        j = int(r.boxes.conf.argmax())                  # best detection only
        cx, cy, w, h = r.boxes.xywh[j].tolist()
        det_conf = float(r.boxes.conf[j])

        crop, box = self._square_crop(img, cx, cy, w, h)
        if crop.size == 0 or min(crop.shape[:2]) < MIN_CROP_PX:
            return FrameResult(str(path), "bad_crop", det_conf=det_conf, box=box)

        crop = cv2.resize(crop, (CLS_SIZE, CLS_SIZE), interpolation=cv2.INTER_AREA)
        probs = self.cls(crop, imgsz=CLS_SIZE, verbose=False)[0].probs
        p_real = float(probs.data[self.real_idx])
        return FrameResult(str(path), "ok", p_real, det_conf, box)

    def check_note(self, paths) -> NoteResult:
        frames = [self.check_frame(p) for p in paths]
        ok = [f for f in frames if f.status == "ok"]

        if not ok:
            return NoteResult("UNCERTAIN", float("nan"), frames,
                              "symbol not found in any photo: retake")

        mean_p = float(np.mean([f.p_real for f in ok]))
        n_pass = sum(f.p_real >= T_REAL for f in ok)

        if mean_p >= T_REAL and n_pass >= MIN_REAL_FRAMES:
            verdict, why = "REAL", "ring detected with high confidence"
        elif mean_p < T_FAKE:
            verdict, why = "FAKE", "no ring detected"
        else:
            verdict, why = "UNCERTAIN", "ambiguous: retake at another angle"
        return NoteResult(verdict, mean_p, frames, why)


# ---------------- output helpers ----------------
COLORS = {"REAL": (0, 180, 0), "FAKE": (0, 0, 220), "UNCERTAIN": (0, 165, 255)}

def annotate(frame: FrameResult, verdict: str, out_dir: Path):
    img = cv2.imread(frame.path)
    if img is None:
        return
    color = COLORS[verdict]
    if frame.box:
        x1, y1, x2, y2 = frame.box
        cv2.rectangle(img, (x1, y1), (x2, y2), color, 3)
        txt = f"{verdict} P(real)={frame.p_real:.2f}" if frame.status == "ok" else frame.status
        cv2.putText(img, txt, (x1, max(25, y1 - 10)),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.9, color, 2, cv2.LINE_AA)
    out_dir.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_dir / Path(frame.path).name), img)

def collect_notes(args):
    """--note: all given images = one note.  --batch DIR: each subfolder = one note."""
    exts = {".jpg", ".jpeg", ".png"}
    if args.batch:
        for sub in sorted(p for p in Path(args.batch).iterdir() if p.is_dir()):
            imgs = sorted(p for p in sub.iterdir() if p.suffix.lower() in exts)
            if imgs:
                yield sub.name, imgs
    else:
        imgs = [Path(p) for p in args.images]
        if args.note:
            yield "note", imgs
        else:
            for p in imgs:                      # each image on its own
                yield p.stem, [p]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("images", nargs="*", help="image paths")
    ap.add_argument("--note", action="store_true", help="treat all images as one banknote")
    ap.add_argument("--batch", help="folder with one subfolder per banknote")
    ap.add_argument("--out", default="inference_out")
    args = ap.parse_args()

    checker = BillChecker()
    out = Path(args.out)
    rows = []

    for note_id, paths in collect_notes(args):
        res = checker.check_note(paths)
        print(f"{note_id:30s} {res.verdict:10s} mean P(real)={res.mean_p_real:.3f}  ({res.reason})")
        for f in res.frames:
            annotate(f, res.verdict, out / "annotated")
            rows.append([note_id, f.path, f.status, f"{f.p_real:.4f}",
                         f"{f.det_conf:.3f}", res.verdict])

    out.mkdir(exist_ok=True)
    with open(out / "results.csv", "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["note", "image", "status", "p_real", "det_conf", "note_verdict"])
        w.writerows(rows)

if __name__ == "__main__":
    main()
```

## Usage

```bash
# each photo judged separately
python infer.py photo1.jpg photo2.jpg

# several photos of the same banknote, one verdict
python infer.py --note front_0deg.jpg front_20deg.jpg front_40deg.jpg

# folder of notes: scans/note_001/*.jpg, scans/note_002/*.jpg ...
python infer.py --batch scans
```

## Tuning the thresholds

Don't keep `T_REAL = 0.90` and `T_FAKE = 0.50` without checking them. Run `check_frame` over your **validation** crops and look at the distribution of `p_real`:

1. Pick `T_REAL` so that **almost no fake note** scores above it (this is your false-accept rate, the costly error).
2. Pick `T_FAKE` so that few real notes score below it.
3. Everything in between becomes UNCERTAIN, which costs a retake, not a wrong answer.
4. Confirm the final numbers once on the **test** set and don't adjust them afterwards.

## Design notes

- **Multi-photo rule:** `MIN_REAL_FRAMES = 1` means one convincing ring is enough, which suits a ring that only shows at certain angles. It is lenient, though: a single lucky glare on a fake could push it through. For stricter screening, set it to 2 and always capture 3 or more angles. I'd suggest this over the "at least one frame" rule I mentioned in the first answer if false accepts matter more to you than convenience.
- **Detector misses** return UNCERTAIN, never FAKE. A missing symbol usually means a bad photo, and treating it as counterfeit would produce false alarms on genuine notes.
- **Class names:** the script finds the `real` class by name from the classifier, so it doesn't matter that Ultralytics sorts folders alphabetically (`fake`=0, `real`=1).
- **Speed:** both models load once in `BillChecker`. For a live camera app, create one instance at startup and call `check_frame` per frame.
- **Same preprocessing as training** is the key requirement. If you changed `PAD` or `imgsz` anywhere in step 5 or step 6, change it here too.
