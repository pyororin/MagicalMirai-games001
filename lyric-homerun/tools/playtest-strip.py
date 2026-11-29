"""テストプレイの連続フレームを、帯(1枚の画像)に並べる。A9・C8 など「動きの感じ」を目視するケース用。

  python lyric-homerun/tools/playtest-strip.py c8 --every 4 --crop 0,0.45,0.75,0.95
  python lyric-homerun/tools/playtest-strip.py a9 --every 6

  先頭名(c8 なら c8-000.jpg, c8-001.jpg …)の画像を shots/ から読み、every 枚ごとに1枚取り、横に並べて <先頭名>-strip.png に保存する。
  --crop は画面の比(左, 上, 右, 下)で切り抜く範囲。
"""
import argparse
import pathlib

from PIL import Image, ImageDraw

SHOTS = pathlib.Path(__file__).resolve().parents[1] / "test" / "playtest" / "shots"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("prefix")
    ap.add_argument("--every", type=int, default=4)
    ap.add_argument("--crop", default="0,0,1,1")
    ap.add_argument("--height", type=int, default=420)
    a = ap.parse_args()
    files = sorted(SHOTS.glob(f"{a.prefix}-[0-9][0-9][0-9].*"))[:: a.every]
    if not files:
        raise SystemExit(f"{SHOTS} に {a.prefix}-NNN が無い")
    l, t, r, b = (float(v) for v in a.crop.split(","))
    tiles = []
    for f in files:
        im = Image.open(f).convert("RGB")
        w, h = im.size
        im = im.crop((int(l * w), int(t * h), int(r * w), int(b * h)))
        im = im.resize((max(1, round(im.width * a.height / im.height)), a.height))
        ImageDraw.Draw(im).text((6, 6), f.stem.split("-")[-1], fill=(0, 0, 0))
        tiles.append(im)
    out = Image.new("RGB", (sum(t.width for t in tiles) + 6 * (len(tiles) - 1), a.height), "white")
    x = 0
    for t in tiles:
        out.paste(t, (x, 0))
        x += t.width + 6
    path = SHOTS / f"{a.prefix}-strip.png"
    out.save(path)
    print(path, len(tiles), "枚")


if __name__ == "__main__":
    main()
