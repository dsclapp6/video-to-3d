"""Tables and the chart from sparse.py's results: .venv/bin/python report.py garden truck playroom"""
import json, sys

import matplotlib
import numpy as np

matplotlib.use("Agg")
import matplotlib.pyplot as plt

from splat import HERE

OUT = HERE / "docs"
BINS = [0, 5, 10, 20, 30, 45, 60, 180]
COLORS = {"truck": "#257de0", "playroom": "#f47230", "garden": "#4a3aa7"}
INK, MUTED, GRID = "#191919", "#666666", "#e6e6e6"


def main(names):
    data = {n: json.load(open(HERE / f"scenes/{n}/sparse_views/results.json")) for n in names}
    fig, (left, right) = plt.subplots(1, 2, figsize=(11, 4.2), sharey=True, facecolor="white")
    for n, d in data.items():
        runs, counts = d["runs"], sorted({r["views"] for r in d["runs"]})
        print(f"\n### {n}\n\n| Training views | PSNR (dB) | SSIM | Median angle to nearest camera | Placed without the other photos |\n|---|---|---|---|---|")
        for c in counts:
            rs = [r for r in runs if r["views"] == c]
            ps = [r["psnr"] for r in rs]
            angle = np.median([v["angle"] for r in rs for v in r["held_out"].values()])
            spread = f" ({min(ps):.1f} to {max(ps):.1f})" if len(ps) > 1 else ""
            alone = ", ".join(f"{r['placed_alone']}/{c}" for r in rs) if rs[0]["placed_alone"] is not None else "all"
            print(f"| {c} | {np.mean(ps):.1f}{spread} | {np.mean([r['ssim'] for r in rs]):.2f} | {angle:.0f}° | {alone} |")

        left.plot(counts, [np.mean([r["psnr"] for r in runs if r["views"] == c]) for c in counts], "-o", color=COLORS[n], lw=2, ms=8, label=n)
        left.scatter([r["views"] for r in runs], [r["psnr"] for r in runs], s=14, color=COLORS[n], alpha=0.5)
        # angle comparison uses the sparse runs only, so it is not dominated by the dense ones
        v = np.array([(x["angle"], x["psnr"], x["ssim"]) for r in runs if r["views"] <= 50 for x in r["held_out"].values()])
        mids, meds = [], []
        for lo, hi in zip(BINS, BINS[1:]):
            m = (v[:, 0] >= lo) & (v[:, 0] < hi)
            if m.sum() >= 5:
                mids.append(np.median(v[m, 0])); meds.append(np.median(v[m, 1]))
                print(f"angle {lo}-{hi}: n={m.sum()} PSNR {meds[-1]:.1f} SSIM {np.median(v[m, 2]):.2f}")
        right.scatter(v[:, 0], v[:, 1], s=8, color=COLORS[n], alpha=0.18, linewidths=0)
        right.plot(mids, meds, "-o", color=COLORS[n], lw=2, ms=8, label=n)

    left.set_xscale("log"); left.set_xticks([3, 6, 12, 24, 50, 200], ["3", "6", "12", "24", "50", "200"]); left.minorticks_off()
    left.set_xlabel("Training views"); left.set_ylabel("PSNR on held-out photos (dB)")
    left.set_title("More cameras, better new views", loc="left", color=INK, fontsize=12)
    right.set_xlabel("Angle from the nearest training camera (degrees)")
    right.set_title("New views fail away from the training cameras", loc="left", color=INK, fontsize=12)
    for ax in (left, right):
        ax.grid(axis="y", color=GRID, lw=0.8); ax.set_axisbelow(True)
        ax.spines[["top", "right", "left"]].set_visible(False)
        ax.tick_params(colors=MUTED, length=0); ax.xaxis.label.set_color(MUTED); ax.yaxis.label.set_color(MUTED)
        ax.legend(frameon=False, labelcolor=INK)
    fig.tight_layout()
    fig.savefig(OUT / "camera_count.png", dpi=150)


main(sys.argv[1:] or ["garden", "truck", "playroom"])
