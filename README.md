# Video to 3D

Turn a video into a 3D scene you can fly through.

[![Flying around a garden table, seen from places no photo was taken](demo/demo.webp)](demo/demo.mp4)

No camera took this shot. The scene was built from 185 ordinary photos of a garden table, and every frame here is drawn from a viewpoint in between them.

The photos are from a **public dataset**, Mip-NeRF 360. The whole path from handheld video to scene was tested on one other public clip. **It has not been tried on a phone video yet.** The biggest limit: the scene holds up near where the camera went and falls apart far from it.

## How it works

![Three steps: the photos, where each one was taken, and the finished scene](docs/how-it-works.jpg)

1. **Pick sharp frames.** The video is cut into 200 equal time slots and the sharpest frame in each is kept.
2. **Find the camera.** The same small details are found in many frames. That is enough to work out where the camera was each time, and where those details sit in space. This is called structure-from-motion.
3. **Grow the scene.** Each point becomes a small, soft, see-through blob of color, called a Gaussian splat. The blobs are moved, resized, recolored and multiplied until they match the frames.
4. **Check it.** One frame in eight is kept out of step 3. The scene is drawn from that frame's position and compared with the real picture.

## Try it

You need a Mac with Apple silicon (M1 or newer), macOS 14, and [Python](https://www.python.org/downloads/) 3.12 or 3.13.

```bash
git clone https://github.com/dsclapp6/video-to-3d.git && cd video-to-3d
./splat my_room.mov
```

The first run installs what it needs into the project folder. When the scene is ready, it opens in your browser. Nothing is uploaded.

| Command | What it does |
|---|---|
| `./splat my_photos/` | Use a folder of photos instead, iPhone HEIC included |
| `./splat --view my_room` | Open a finished scene again |
| `./splat my_room.mov --iters 15000` | Train longer than the default 7,000 steps |
| `./splat my_room.mov --frames 300 --size 1600` | Keep more frames, at a higher resolution |
| `.venv/bin/python get_demo.py && ./splat data/garden` | Build the garden scene (195 MB download). The clip above used larger photos and 20,000 steps |
| `.venv/bin/python check.py` | Run the fast self-checks |

In the viewer, press **Play tour**, or drag to look and use W A S D to move. A slider jumps to any frame, and a checkbox lays the real picture over the scene.

### Filming guide

1. **Walk, don't turn on the spot.** Depth comes from seeing the same thing from two places.
2. Go around the edge facing inward, slowly, for 60 to 90 seconds. Do it again at another height, and end where you began.
3. Use plenty of light. Blur is the most common cause of a poor scene.
4. Keep people, pets and screens still or out of the shot. Bare walls, mirrors and windows are hard, so leave some clutter in view.
5. On an iPhone, turn HDR video off, stay on the 1x lens, and hold a finger on the screen to lock focus.

If part of a video can't be lined up, the program names the seconds to film again.

## Accuracy and limits

| Test | Truth | Result |
|---|---|---|
| Handheld desk video, 87 s, 640x480 | 25 frames it never saw | 26.4 dB PSNR, 0.915 SSIM |
| Same video: path of the camera | Motion capture, 22 m walk | 7.6 cm typical error, 17 cm worst |
| Garden, 161 photos | 24 photos it never saw | 29.3 dB PSNR, 0.894 SSIM |
| Phone video | | Not tested |

PSNR measures how far off the colors are, in decibels. Below 20 looks wrong and 25 to 30 looks good. SSIM measures whether edges and texture match, and 1 is identical. The camera-path error is after matching scale, position and start time, which video alone can't give.

- **Anything that moves** while you film turns into smears.
- **Shiny, see-through or blank surfaces** confuse step 2.
- **There is no real size.** Video can't tell a room from a doll's house.
- **It needs many viewpoints.** I tested three scenes with 3 to 50 photos each. With 3 or 6 photos they came apart. It took 24 to 50, all the way around, to look believable. [The full test](docs/how-many-cameras.md) has the pictures.

## The story

With 219 photos of a truck, the view from above still fell to pieces. The [build log](BUILD_LOG.md) explains why, and what else went wrong.

## Credits

**Built here:** choosing frames, the checks and messages around each step, the train and test split, the scoring, the camera-count experiment, and the viewer's controls and tour.

**Built on:** two libraries do the hardest steps. [COLMAP](https://colmap.github.io), through `pycolmap` (BSD), finds the camera. [msplat](https://github.com/rayanht/msplat) (Apache 2.0) trains the splats on the Mac's graphics chip. [Spark](https://sparkjs.dev) and [three.js](https://threejs.org) (both MIT, included in `viewer/vendor/`) draw the scene in the browser. The method is from [3D Gaussian Splatting](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) (Kerbl et al., 2023).

**Pictures:** the garden is from [Mip-NeRF 360](https://jonbarron.info/mipnerf360/) (Barron et al., 2022), released under [CC BY 4.0](https://smerf-3d.github.io/#data); the renders here are made from it. The desk video is from the [TUM RGB-D benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) (CC BY 4.0).

The code is under the [MIT License](LICENSE).
