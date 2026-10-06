#!/usr/bin/env python3
import json, base64, io, sys
from PIL import Image
import numpy as np
from scipy.signal import correlate2d

def solve(resp_file, hq_file):
    with open(resp_file, 'r') as f:
        content = f.read()
    start = content.find('{')
    if start == -1:
        print("ERROR: No JSON start found", file=sys.stderr)
        sys.exit(1)
    data = json.loads(content[start:])

    points = data['data']['point']
    bg_b64 = data['data']['bgImg'].split(',')[1]
    bg = Image.open(io.BytesIO(base64.b64decode(bg_b64)))
    hq = Image.open(hq_file)

    reconstructed = Image.new('RGBA', (363, 142))
    for i, p in enumerate(points):
        col, row = i % 33, i // 33
        sx, sy = abs(int(p[0])), abs(int(p[1]))
        reconstructed.paste(bg.crop((sx, sy, sx+11, sy+71)), (col*11, row*71))

    hq_arr = np.array(hq.resize((56, 56), Image.Resampling.LANCZOS).convert('RGB'))
    bg_arr = np.array(reconstructed.convert('RGB'))
    score = sum(correlate2d(bg_arr[:,:,c].astype(float), hq_arr[:,:,c].astype(float), mode='valid') for c in range(3))
    hq_energy = np.sum(hq_arr.astype(float)**2)
    bg_window_energy = np.zeros_like(score)
    for c in range(3):
        bg_sq = bg_arr[:,:,c].astype(float)**2
        for i in range(score.shape[0]):
            for j in range(score.shape[1]):
                bg_window_energy[i,j] += np.sum(bg_sq[i:i+56, j:j+56])
    score_norm = score / np.sqrt(bg_window_energy * hq_energy)
    best_y, best_x = np.unravel_index(np.argmax(score_norm), score_norm.shape)
    print(f'GAP_X={best_x}')

if __name__ == '__main__':
    # 用法：python captcha_solver.py <response.json> <hq_img.png>
    if len(sys.argv) < 3:
        print('Usage: captcha_solver.py <response.json> <hq.png>', file=sys.stderr)
        sys.exit(2)
    solve(sys.argv[1], sys.argv[2])
