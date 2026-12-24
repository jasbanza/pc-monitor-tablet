# Usage: python gif.py <folder with frames> <GIF to write>
# Also writes <folder>-sheet.png: 12 frames of the finished GIF, for a quick check.
import glob, json, os, sys
from PIL import Image, ImageChops

COLORS = 96
SAME = 255  # the transparent color: this pixel is unchanged since the last frame

folder, target = sys.argv[1:]
frames = [Image.open(f).convert('RGB') for f in sorted(glob.glob(f'{folder}/*.png'))]
delays = json.load(open(f'{folder}/delays.json'))
w, h = frames[0].size

# One palette for the whole GIF, from a sample of the frames
pick = frames[::max(1, len(frames) // 12)]
strip = Image.new('RGB', (w, h * len(pick)))
for i, frame in enumerate(pick):
    strip.paste(frame, (0, h * i))
sample = strip.quantize(COLORS, method=Image.Quantize.MEDIANCUT, kmeans=1)
palette = (sample.getpalette()[:COLORS * 3] + [0] * 768)[:768]

images, durations, last = [], [], None
for frame, ms in zip(frames, delays):
    now = Image.frombytes('L', (w, h), frame.quantize(palette=sample, dither=Image.Dither.NONE).tobytes())
    pixels = now.copy()
    if last is not None:
        diff = ImageChops.difference(now, last)
        if not diff.getbbox():
            durations[-1] += ms
            continue
        pixels.paste(SAME, mask=diff.point([255] + [0] * 255))
    image = Image.frombytes('P', (w, h), pixels.tobytes())
    image.putpalette(palette)
    images.append(image)
    durations.append(ms)
    last = now
images[0].save(target, save_all=True, append_images=images[1:], duration=durations, loop=0, transparency=SAME, disposal=1, optimize=False)

gif = Image.open(target)
sheet = Image.new('RGB', (3 * 640, 4 * 430))
for i in range(12):
    gif.seek(round(i * (gif.n_frames - 1) / 11))
    sheet.paste(gif.convert('RGB').resize((636, 427)), (i % 3 * 640, i // 3 * 430))
sheet.save(f'{folder}-sheet.png')
