#!/usr/bin/env python3
"""Generate a standalone Pages site; never modifies source photographs."""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import os
import json
import shutil
import time
from datetime import datetime
from fractions import Fraction
import math
from io import BytesIO
from pathlib import Path
from PIL import Image, ImageCms, ImageOps

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'originals'
OUTPUT = ROOT / 'dist'
CACHE = ROOT / '.build-cache'
CACHE_VERSION = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]
THUMB_WIDTH = 1000
THUMB_VERSION = 'width1000-v2'
SUPPORTED = {'.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff'}

def capture_timestamp(source):
    # DateTimeOriginal is the capture date, not the file's modification date.
    exif = source.getexif()
    try:
        original = exif.get_ifd(34665).get(36867) or exif.get(36867)
        if isinstance(original, bytes):
            original = original.decode('ascii')
        captured = datetime.strptime(original.strip().rstrip('\x00'), '%Y:%m:%d %H:%M:%S')
        return int(captured.strftime('%Y%m%d%H%M%S'))
    except (AttributeError, TypeError, ValueError, UnicodeError, OSError, KeyError):
        return 0


def photo_details(source, captured):
    """Publish only selected photographic metadata, never GPS or other EXIF."""
    details = {}
    exif = source.getexif()
    try:
        tags = exif.get_ifd(34665)
    except (TypeError, ValueError, OSError, KeyError):
        tags = {}
    def text(tag, group):
        value = group.get(tag)
        if isinstance(value, bytes):
            value = value.decode('utf-8', errors='replace')
        return value.strip(' \x00') if isinstance(value, str) else ''
    for key, tag, group in [('camera', 272, exif), ('lens', 42036, tags)]:
        value = text(tag, group)
        if value:
            details[key] = value
    if captured:
        date = str(captured).zfill(14)
        details['date'] = f'{date[:4]}-{date[4:6]}-{date[6:8]}'
    def number(tag):
        try:
            value = float(tags.get(tag))
            return value if math.isfinite(value) and value > 0 else None
        except (TypeError, ValueError, ZeroDivisionError, OverflowError):
            return None
    aperture, shutter, focal = (number(tag) for tag in (33437, 33434, 37386))
    # Prefer ISOSpeed, then the older photographic sensitivity field.
    iso = number(34867) or number(34855)
    if aperture:
        details['aperture'] = f'f/{aperture:g}'
    if shutter:
        details['shutter'] = f'{Fraction(shutter).limit_denominator(10000)} s' if shutter < 1 else f'{shutter:g} s'
    if iso:
        details['iso'] = f'ISO {iso:g}'
    if focal:
        details['focal'] = f'{focal:g} mm'
    return details


def process_photo(path, overrides, use_cache=True):
    key = path.relative_to(SOURCE).as_posix()
    settings = overrides.get(key, {})
    digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    name = hashlib.sha256(key.encode()).hexdigest()[:10] + '-' + digest + '.webp'
    thumb_name = name.removesuffix('.webp') + '-' + THUMB_VERSION + '.webp'
    cache_dir = CACHE / CACHE_VERSION / (hashlib.sha256(key.encode()).hexdigest()[:10] + '-' + digest)
    cached_thumb = cache_dir / 'thumb.webp'
    cached_full = cache_dir / 'full.webp'
    cached_metadata = cache_dir / 'metadata.json'
    if use_cache and cached_thumb.is_file() and cached_full.is_file() and cached_metadata.is_file():
        try:
            metadata = json.loads(cached_metadata.read_text())
            shutil.copyfile(cached_thumb, OUTPUT / 'images/thumbs' / thumb_name)
            shutil.copyfile(cached_full, OUTPUT / 'images/fulls' / name)
            return ({'thumb': f'images/thumbs/{thumb_name}', 'full': f'images/fulls/{name}',
                     'alt': settings.get('alt', ''), 'position': settings.get('position', '50% 50%'),
                     **metadata, 'pin': settings.get('pin') if type(settings.get('pin')) is int and settings['pin'] > 0 else None}, True)
        except (OSError, ValueError, KeyError):
            pass
    with Image.open(path) as source:
        captured = capture_timestamp(source)
        details = photo_details(source, captured)
        image = ImageOps.exif_transpose(source)
        profile = image.info.get('icc_profile')
        if profile:
            image = ImageCms.profileToProfile(image, ImageCms.ImageCmsProfile(BytesIO(profile)), ImageCms.createProfile('sRGB'), outputMode='RGB')
        elif image.mode in ('RGBA','LA') or 'transparency' in image.info:
            rgba = image.convert('RGBA')
            image = Image.new('RGB', rgba.size, '#171b1c')
            image.paste(rgba, mask=rgba.getchannel('A'))
        else:
            image = image.convert('RGB')
        # Match the gallery's column width without enlarging smaller images.
        scale = min(1, THUMB_WIDTH / image.width)
        thumb = image.copy()
        if scale < 1:
            thumb = thumb.resize((max(1, math.floor(image.width * scale)),
                                  max(1, math.floor(image.height * scale))),
                                 Image.Resampling.LANCZOS)
        large = image.copy()
        large.thumbnail((2560,2560), Image.Resampling.LANCZOS)
        thumb.save(OUTPUT/'images/thumbs'/thumb_name, 'WEBP', quality=80, method=6)
        large.save(OUTPUT/'images/fulls'/name, 'WEBP', quality=90, method=6)
        metadata = {'width': large.width, 'height': large.height, 'captured': captured, 'details': details}
        if use_cache:
            cache_dir.mkdir(parents=True, exist_ok=True)
            cached_metadata.unlink(missing_ok=True)
            shutil.copyfile(OUTPUT / 'images/thumbs' / thumb_name, cached_thumb)
            shutil.copyfile(OUTPUT / 'images/fulls' / name, cached_full)
            cached_metadata.write_text(json.dumps(metadata))
        return ({'thumb': f'images/thumbs/{thumb_name}', 'full': f'images/fulls/{name}',
                 'alt': settings.get('alt', ''), 'position': settings.get('position', '50% 50%'),
                 **metadata, 'pin': settings.get('pin') if type(settings.get('pin')) is int and settings['pin'] > 0 else None}, False)


def build(workers, use_cache=True):
    overrides = json.loads((ROOT / 'photo-settings.json').read_text())
    photos = []
    paths = sorted(path for path in SOURCE.rglob('*')
                   if path.is_file() and path.suffix.lower() in SUPPORTED)
    found = len(paths)
    paths = [path for path in paths
             if overrides.get(path.relative_to(SOURCE).as_posix(), {}).get('excluded') is not True]
    total = len(paths)
    started = time.monotonic()
    print(f'Found {found} photographs. Including {total}, excluding {found - total}. Preparing output...', flush=True)
    # Fresh output means deleting a source photo also removes its published copies.
    if OUTPUT.exists():
        shutil.rmtree(OUTPUT)
    shutil.copytree(ROOT / 'site', OUTPUT)
    for directory in ['images/thumbs', 'images/fulls']:
        (OUTPUT / directory).mkdir(parents=True, exist_ok=True)
    workers = min(workers, max(1, total))
    print(f'Processing with {workers} worker(s).', flush=True)
    photos = [None] * total
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = {executor.submit(process_photo, path, overrides, use_cache): (index, path)
                   for index, path in enumerate(paths)}
        for completed, future in enumerate(as_completed(futures), 1):
            index, path = futures[future]
            try:
                photos[index], cached = future.result()
            except Exception as error:
                raise RuntimeError(f'Failed to process {path.relative_to(SOURCE)}') from error
            action = 'Cached' if cached else 'Processed'
            print(f'[{completed}/{total}] {action} {path.relative_to(SOURCE)}', flush=True)
    (OUTPUT / 'photos.json').write_text(json.dumps(photos,indent=2)+'\n')
    # Updated assets get fresh URLs so browsers cannot reuse an older build.
    index_path = OUTPUT / 'index.html'
    html = index_path.read_text()
    for asset in ('style.css', 'gallery.js'):
        version = hashlib.sha256((OUTPUT / asset).read_bytes()).hexdigest()[:12]
        html = html.replace(f'"{asset}"', f'"{asset}?v={version}"')
    index_path.write_text(html)
    (OUTPUT / '.nojekyll').touch()
    elapsed = time.monotonic() - started
    print(f'Built {len(photos)} photographs in {elapsed:.1f}s. Output: {OUTPUT}', flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    default_workers = 1 if os.environ.get('CI') else min(4, os.cpu_count() or 1)
    parser.add_argument('--workers', type=int, default=default_workers,
                        help=f'Number of photos to process at once (default: {default_workers})')
    parser.add_argument('--no-cache', action='store_true', help='Build images without reading or writing the cache')
    args = parser.parse_args()
    if args.workers < 1:
        parser.error('--workers must be at least 1')
    build(args.workers, use_cache=not args.no_cache)
