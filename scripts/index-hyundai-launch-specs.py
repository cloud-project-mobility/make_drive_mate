"""Build the public DriveMate launch records and their text/photo retrieval vectors.

Use --model-dir with the pinned ONNX files and tokenizer listed in README. Input photos
are fetched from Wikimedia Commons. Only public catalog data enters the encoder.
"""
import argparse
import hashlib
import json
import shutil
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps
from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets/vehicles"
SERVER = ROOT / "backend-spring/src/main/resources/vehicle-catalog"
MODEL = "Xenova/clip-vit-base-patch32@6b7c523703ae26e39be4b03774966f8571c7f523"
MODEL_FILES = {
    "vision_model_quantized.onnx": "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299",
    "text_model_quantized.onnx": "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a",
    "tokenizer.json": "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd",
    "preprocessor_config.json": "6f638fb9401a6d6296feff533ee7efe657b787c49f954f82f5906b36ef2a1b1f",
}
PROMPTS = {
    "dimensions": "What are the vehicle body dimensions, length width height and wheelbase in millimeters?",
    "power": "Vehicle powertrain specifications: engine displacement, fuel and peak power or battery capacity and electric motor power.",
    "photo": "A photograph of the exterior of the Hyundai car.",
}


def dump(path, value, compact=False):
    raw = json.dumps(value, ensure_ascii=False, allow_nan=False, indent=None if compact else 2,
                     separators=(",", ":") if compact else (",", ": ")) + "\n"
    path.write_text(raw, encoding="utf-8")


def photo(row, cache):
    filename = row["photoFile"]
    digest = hashlib.md5(filename.encode(), usedforsecurity=False).hexdigest()
    url = f"https://upload.wikimedia.org/wikipedia/commons/{digest[0]}/{digest[:2]}/{quote(filename)}"
    original = cache / filename
    if not original.exists():
        with urlopen(Request(url, headers={"User-Agent": "DriveMate/1.0 (vehicle catalog, GitHub cloud-project-mobility)"}), timeout=45) as r:
            data = r.read(10_000_001)
        if len(data) > 10_000_000 or not data.startswith(b"\xff\xd8"):
            raise ValueError("Unexpected source image")
        original.write_bytes(data)
    target = ASSETS / (row["id"] + ".jpg")
    if hashlib.sha256(original.read_bytes()).hexdigest() != row["originalSHA256"]:
        raise ValueError("Original image has changed; review the new photo and license before indexing")
    if row.get("preserveOriginal"):
        shutil.copyfile(original, target)
    else:
        with Image.open(original) as downloaded:
            image = ImageOps.exif_transpose(downloaded).convert("RGB")
            image.thumbnail((960, 960), Image.Resampling.LANCZOS)
            image.save(target, quality=87, optimize=True)
    shutil.copyfile(target, SERVER / "images" / target.name)
    return original, target, url


def unit(values):
    flat = np.asarray(values).reshape(-1)
    if flat.size != 512 or not np.isfinite(flat).all() or np.linalg.norm(flat) == 0:
        raise ValueError("Invalid CLIP projection")
    return [round(float(x), 6) for x in flat / np.linalg.norm(flat)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, required=True)
    parser.add_argument("--photo-cache", type=Path, required=True)
    args = parser.parse_args()
    for filename, expected in MODEL_FILES.items():
        with (args.model_dir / filename).open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
                raise ValueError("Unexpected model file: " + filename)
    args.photo_cache.mkdir(parents=True, exist_ok=True)
    so = ort.SessionOptions()
    so.intra_op_num_threads = 1
    so.inter_op_num_threads = 1
    def session(file):
        return ort.InferenceSession(str(args.model_dir / file), so, providers=["CPUExecutionProvider"])
    vision = session("vision_model_quantized.onnx")
    text = session("text_model_quantized.onnx")
    tokenizer = Tokenizer.from_file(str(args.model_dir / "tokenizer.json"))
    processor = json.loads((args.model_dir / "preprocessor_config.json").read_text())
    def encode_text(sentence):
        encoded = tokenizer.encode(sentence)
        inputs = {"input_ids": np.array([encoded.ids], dtype=np.int64),
                  "attention_mask": np.array([encoded.attention_mask], dtype=np.int64)}
        return unit(text.run(["text_embeds"], {i.name: inputs[i.name] for i in text.get_inputs()})[0])
    def encode_image(path):
        with Image.open(path) as src:
            # CLIP resizes the short edge to 224 and center-crops a square.
            image = ImageOps.fit(src.convert("RGB"), (224, 224), method=Image.Resampling.BICUBIC)
            pixels = np.asarray(image, dtype=np.float32) * processor["rescale_factor"]
        pixels = (pixels - processor["image_mean"]) / processor["image_std"]
        return unit(vision.run(["image_embeds"], {"pixel_values": pixels.transpose(2, 0, 1)[None].astype(np.float32)})[0])

    rows = json.loads((ASSETS / "hyundai-launch-specs.json").read_text())
    catalog_path = ASSETS / "catalog.json"
    ids = {r["id"] for r in rows}
    if len(ids) != len(rows):
        raise ValueError("Duplicate launch specification ID")
    catalog = [r for r in json.loads(catalog_path.read_text()) if r["id"] not in ids]
    index = {"model": MODEL, "dimensions": 512, "prompts": {k: encode_text(v) for k, v in PROMPTS.items()}, "vehicles": {}}
    for row in rows:
        key = row["id"]
        original, packaged, url = photo(row, args.photo_cache)
        electric = row["powertrain"] == "EV"
        drive = "electric" if electric else "gasoline"
        identity = f'{row["year"]} Hyundai {row["english"]} {drive} {row["shape"]}'
        descriptions = {
            "dimensions": f'{identity}. Body dimensions: length {row["length"]} mm, width {row["width"]} mm, height {row["height"]} mm, wheelbase {row["wheelbase"]} mm.',
            "power": (f'{identity}. Battery capacity {row["battery"]} kWh and maximum motor output {row["power"]} kW.' if electric else
                      f'{identity}. Gasoline engine displacement {row["displacementCc"]} cc, peak output {row["powerPs"]} metric horsepower at {row["rpm"]} rpm.'),
        }
        index["vehicles"][key] = {
            **{k: encode_text(v) for k, v in descriptions.items()}, "photo": encode_image(packaged),
            "imageOriginal": url, "originalSHA256": hashlib.sha256(original.read_bytes()).hexdigest(),
            "packagedSHA256": hashlib.sha256(packaged.read_bytes()).hexdigest(),
        }
        catalog.append(dict(id=key, manufacturer="현대", model=row["model"], generation=row["generation"],
                            yearFrom=row["year"], yearTo=row["year"], powertrains=[row["powertrain"]],
                            imageSourceUrl="https://commons.wikimedia.org/wiki/File:" + quote(row["photoFile"]),
                            imageAuthor=row["photoAuthor"], imageLicense=row["photoLicense"],
                            imageLicenseUrl=row["photoLicenseUrl"],
                            representative=True, note=row["photoNote"], imageObjectKey=f"data/vehicle-catalog/{key}.jpg"))
    dump(ASSETS / "launch-vectors.json", index, compact=True)
    dump(catalog_path, catalog)
    shutil.copyfile(catalog_path, SERVER / "catalog.json")
    print(f'{len(rows)} vehicles, {len(rows) * 3} evidence vectors, {len(PROMPTS)} query vectors, 512 dimensions')


if __name__ == "__main__":
    main()
