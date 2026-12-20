# How many cameras does it take?

Part of [Video to 3D](../README.md).

**Between 24 and 50 cameras, all the way around. The easiest scene looked believable from 24 photos; the other two needed about 50. With 3 or 6, every scene came apart.**

The question matters beyond this project. A sports replay "from an angle no camera filmed" has only the cameras that were rolling at that moment.

## The test

Three public scenes: a garden table (185 photos), a parked truck (251) and a playroom (225). For each one I trained on 3, 6, 12, 24 and 50 photos, and on all of them, and on 36 for the last two. Each count below "all" was run three times with different photos, spread evenly along the photographer's path. Every model was scored on the same held-out photos, one in eight, which no model trained on.

PSNR measures color error in decibels, and SSIM measures matching structure. Higher is better for both.

![Score against camera count, and against distance from the nearest camera](camera_count.png)

### Garden

| Training views | PSNR (dB) | SSIM | Median angle to nearest camera | Placed alone |
|---|---|---|---|---|
| 3 | 13.2 (13.0 to 13.5) | 0.26 | 47° | 0/3, 0/3, 3/3 |
| 6 | 14.5 (14.2 to 14.7) | 0.37 | 43° | 5/6, 6/6, 6/6 |
| 12 | 19.6 (19.4 to 20.0) | 0.57 | 18° | 6/12, 7/12, 7/12 |
| 24 | 24.5 (24.3 to 24.7) | 0.77 | 10° | 24/24, 24/24, 24/24 |
| 50 | 27.6 (27.4 to 27.7) | 0.86 | 8° | 50/50, 50/50, 50/50 |
| 161 | 29.3 | 0.89 | 5° | all |

### Truck

| Training views | PSNR (dB) | SSIM | Median angle to nearest camera | Placed alone |
|---|---|---|---|---|
| 3 | 10.1 (9.6 to 10.9) | 0.32 | 30° | 0/3, 0/3, 0/3 |
| 6 | 12.3 (11.8 to 12.8) | 0.41 | 18° | 3/6, 0/6, 0/6 |
| 12 | 15.9 (15.5 to 16.0) | 0.57 | 8° | 4/12, 4/12, 5/12 |
| 24 | 19.3 (18.8 to 19.7) | 0.72 | 5° | 19/24, 17/24, 17/24 |
| 36 | 21.1 (20.8 to 21.3) | 0.79 | 5° | 32/36, 27/36, 34/36 |
| 50 | 22.6 (22.5 to 22.7) | 0.82 | 4° | 50/50, 50/50, 50/50 |
| 219 | 25.0 | 0.88 | 2° | all |

### Playroom

| Training views | PSNR (dB) | SSIM | Median angle to nearest camera | Placed alone |
|---|---|---|---|---|
| 3 | 10.0 (9.1 to 10.9) | 0.49 | 55° | 0/3, 0/3, 0/3 |
| 6 | 11.3 (9.7 to 12.2) | 0.52 | 34° | 0/6, 3/6, 0/6 |
| 12 | 13.8 (12.1 to 15.2) | 0.62 | 25° | 0/12, 2/12, 4/12 |
| 24 | 17.1 (15.7 to 18.7) | 0.71 | 16° | 8/24, 6/24, 11/24 |
| 36 | 20.8 (20.0 to 21.6) | 0.79 | 13° | 34/36, 12/36, 29/36 |
| 50 | 23.6 (22.8 to 24.3) | 0.84 | 13° | 44/50, 45/50, 44/50 |
| 196 | 29.7 | 0.92 | 7° | all |

"Placed alone" is how many of those cameras the software could position when given only those photos, for each of the three runs.

**These scores flatter the small runs.** Their camera positions, and the points they start from, came from the full photo set. "Placed alone" shows how far they would have got without that help.

## What it looks like

Near the photographer's path, beside the real photo:

![The garden from held-out viewpoints](views_near_path.jpg)

Swung 25 and 50 degrees upward, where no photo was taken. There is nothing to score against here, so this is judged by eye:

![The garden from above the path](views_above_path.jpg)

With 3 photos the garden is shreds. With 6 and 12 the table is recognizable, but there are holes torn in the ground beside it. From 24 up it holds together, even from above. In the top row the sky stays partly black at almost every count, which is why those scores are low while the table looks right.

**Height mattered as much as number.** The garden was photographed from about 10 to 40 degrees above the table, and its view from above survives. The truck was photographed only from about 7 to 17 degrees, at head height. Even with 219 photos, its view from 50 degrees higher fell apart.

## Spacing

Going around the truck, the average gap between neighboring cameras was 30 degrees with 12 photos, 15 with 24, 10 with 36 and 7 with 50. The photos were not perfectly even: the largest gaps were 61 to 75 degrees with 12 photos, and 22 to 25 with 50.

Covering part of the circle should need fewer cameras at the same spacing: about 13 for a 90-degree arc at 7 degrees. That is arithmetic, not something I tested.

## What it means for a multi-camera replay

1. **A handful of broadcast angles is not enough for splats.** Three cameras produced shreds in all three scenes, even with camera positions most of those runs could not have found by themselves. Body models and a modeled field are the better tool there.
2. **Keep the virtual camera near the real ones.** Within about 10 degrees is a sensible limit for anything drawn from the footage itself.
3. **A view from above needs a camera above.** More cameras at head height won't create it.
4. **Find the cameras from something known, such as field markings.** Matching 3 to 12 pictures to each other usually failed here.

## How far to trust it

- These scenes hold still. In a play, every instant is a new scene seen only by the cameras rolling at that moment. **Expect to need more cameras than this, not fewer.** I did not test that.
- This is the standard training recipe, 7,000 steps. Methods made for very few photos may do better. I did not test any.
- The scores are measured. "Believable" is my judgment from looking at the pictures.

## Run it again

The garden alone:

```bash
.venv/bin/python get_demo.py && .venv/bin/python sparse.py data/garden --counts 3 6 12 24 50 && .venv/bin/python report.py garden
```

The truck (Tanks and Temples) and playroom (Deep Blending) photos come in one [683 MB download](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/datasets/input/tandt_db.zip). Their pictures are not shown here because their licenses don't clearly allow it. Unzip it into `data/tandt_db`, then:

```bash
.venv/bin/python sparse.py data/tandt_db/tandt/truck/images data/tandt_db/db/playroom/images && .venv/bin/python report.py
```

Finished runs are kept, so it can be stopped and started again.
