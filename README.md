# Video to 3D

Turn a video into a 3D scene you can fly through.

<a href="demo/demo.mp4"><img src="demo/demo.webp" alt="Flying around a garden table, seen from places no photo was taken" width="100%"></a>

No camera took this shot. The scene was built from 185 ordinary photos of a garden table, and every frame here is drawn from a viewpoint in between them.

The photos are from a **public dataset**, Mip-NeRF 360. Both the Mac program and the website were also tested on four public phone clips. The biggest limit: the scene holds up near where the camera went and falls apart far from it.

**Try it in your browser: [splat.darioushclapp.com](https://splat.darioushclapp.com).** Film something with your camera, or pick a video, and the scene grows while you watch. With no video at hand, press **Watch it build** to see an example clip turned into a scene.

## How it works

<p>
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/how-it-works-phone-dark.webp">
  <source media="(max-width: 600px)" srcset="docs/how-it-works-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="docs/how-it-works-dark.webp">
  <img alt="Four steps. 1: nine photos of a garden table. 2: a cloud of colored points seen from above, ringed by blue dots where the photos were taken. 3: one view of the table drawn as points, then as solid blobs, then as the finished scene. 4: the left half of a real photo joined to the right half of the same view drawn from the scene, marked 30.5 dB." src="docs/how-it-works-light.webp" width="100%">
</picture>
</p>

1. **Pick sharp frames.** The video is cut into 200 equal time slots and the sharpest frame in each is kept.
2. **Find the camera.** The same small details are found in many frames. That is enough to work out where the camera was each time, and where those details sit in space. This is called structure-from-motion. In the picture, each blue dot is one photo's position.
3. **Grow the scene.** Each point becomes a small, soft, see-through blob of color, called a Gaussian splat. The blobs are moved, resized, recolored and multiplied until they match the frames. The picture shows one view three ways: the points it starts from, a sample of the blobs drawn solid, and the finished scene.
4. **Check it.** One frame in eight is kept out of step 3. The scene is drawn from that frame's position and compared with the real picture. Here the left half is the photo and the right half is drawn. This view scores 30.5 dB, and the 24 test photos average 29.3 ([what that means](#accuracy-and-limits)).

### How many photos does it take?

<p>
<picture>
  <source media="(max-width: 600px)" srcset="docs/how-many-photos-phone.webp">
  <img alt="The same view of the garden table drawn from scenes built with 3, 6, 12 and 24 photos. With 3 it is shreds. With 6 and 12 the table is there but the ground is torn. With 24 it looks whole." src="docs/how-many-photos.webp" width="100%">
</picture>
</p>

None of these four scenes was trained on a photo from this spot. The garden was the easiest of three places I tested, with 3 to 50 photos each, and their camera positions came from the full set of photos. With 3 or 6 photos, every place came apart somewhere. It took 24 to 50, all the way around, to look believable. [The full test](docs/how-many-cameras.md) has the scores and more pictures.

## Try it

You need a Mac with Apple silicon (M1 or newer), macOS 14, and [Python](https://www.python.org/downloads/) 3.12 or 3.13.

```bash
git clone https://github.com/dsclapp6/video-to-3d.git && cd video-to-3d
./splat my_room.mov
```

To scan your own room:

1. Film it, following the [guide below](#filming-guide), and AirDrop the video to your Mac.
2. In Terminal, type `./splat ` with a space after it, drag the video in, and press Return.
3. Wait. The garden's 185 photos took about 14 minutes on a busy M4 Pro. The scene then opens in your browser.
4. Lying on its side? Press **Turn upright**. To come back another day, run `./splat --view` and the video's name.

The first run installs what it needs into the project folder. A second video with the same name replaces the first scene, so add `--name` to keep both.

| Command | What it does |
|---|---|
| `./splat my_photos/` | Use a folder of photos instead, iPhone HEIC included |
| `./splat --view my_room` | Open a finished scene again |
| `./splat my_room.mov --iters 15000` | Train longer than the default 7,000 steps |
| `./splat my_room.mov --frames 300 --size 1600` | Keep more frames, at a higher resolution |
| `.venv/bin/python get_demo.py && ./splat data/garden` | Build the garden scene (195 MB download). The clip above used larger photos and 20,000 steps |
| `.venv/bin/python check.py` | Run the fast self-checks |
| `.venv/bin/python docs/desk_test.py` | Repeat the two desk-video results below (downloads 27 MB) |
| `.venv/bin/python docs/phone_test.py` | Repeat the four phone-clip rows below (downloads 250 MB) |

In the viewer, press **Play tour**, or drag to look and use W A S D to move. A slider jumps to any frame, and a checkbox lays the real picture over the scene.

### Filming guide

1. **Walk, don't turn on the spot.** Depth comes from seeing the same thing from two places.
2. Go around the edge facing inward, slowly, for 60 to 90 seconds. Do it again at another height, and end where you began.
3. Use plenty of light. Blur is the most common cause of a poor scene.
4. Keep people, pets and screens still or out of the shot. Bare walls, mirrors and windows are hard, so leave some clutter in view.
5. On an iPhone, turn HDR video off, stay on the 1x lens, and hold a finger on the screen to lock focus.

If part of a video can't be lined up, the program names the seconds to film again.

## In the browser

The [website](https://splat.darioushclapp.com) does a lighter version of this with nothing to install. It is separate code (in [web/](web/)), all written for this project: the camera tracker, the trainer (on WebGPU, which lets a web page use the graphics chip) and the 3D view. It differs from the Mac program in four ways:

- It works at 640 pixels wide, with about 56,000 to 140,000 splats and one color per splat from every side. The Mac program keeps more detail and lets shine change as you move.
- It finishes about a minute after you pick a video, and it is less sharp. On the garden it scores 27.7 dB where the Mac program scores 29.3.
- It uses only the first minute of a video, so go around once.
- It keeps you near where the camera went. Move away and the view first zooms in a little, then stops, because past that point there is nothing real to show.
- It turns down a clip that is too short, too dark or filmed standing still, and stops early if it loses the camera for much of the clip.
- It follows the camera forward in time. If it loses track in a fast, shaky video, that part is left out.

A finished scan is gone when you close the page. **Download** saves it as a `.ply` file, which most splat viewers can open.

Without WebGPU you still get the camera path and a rough sketch. To run it yourself, use `python3 -m http.server -d web` and open `localhost:8000`.

## Accuracy and limits

| Test | Truth | Result |
|---|---|---|
| Handheld desk video, 87 s, 640x480 | 25 frames it never saw | 26.4 dB PSNR, 0.915 SSIM |
| Same video: path of the camera | Motion capture, 22 m walk | 7.6 cm typical error, 17 cm worst |
| Garden, 161 photos | 24 photos it never saw | 29.3 dB PSNR, 0.894 SSIM |
| Mac program, three steady phone clips | 25 frames of each it never saw | 29.1 to 31.2 dB PSNR, 0.903 to 0.938 SSIM |
| Mac program, one fast, shaky phone clip | 25 frames it never saw | 25.9 dB PSNR, 0.881 SSIM |
| Browser, three steady phone clips | Frames kept out of training | 24.3 to 25.5 dB PSNR |
| Browser, one fast, shaky phone clip | Frames kept out of training | 23.6 dB PSNR |
| Browser: path of the camera in the desk video | The Mac program's path | Typically 2% of the path's width and 4 degrees off |

PSNR measures how far off the colors are, in decibels. Below 20 looks wrong and 25 to 30 looks good. In every test, the held-out frames still helped find the camera. SSIM measures whether edges and texture match, and 1 is identical. The camera-path error is after matching scale, position and start time, which video alone can't give.

- **Anything that moves** while you film turns into smears.
- **Shiny, see-through or blank surfaces** confuse step 2.
- **A video filmed with the phone turned can open on its side.** Two of the four phone clips did in the Mac viewer. Press **Turn upright** until it stands; the viewer remembers.
- **There is no real size.** Video can't tell a room from a doll's house.
- **It needs many viewpoints.** The places I tested took 24 to 50 photos to look believable, taken all the way around.
- **The website has not run on a real phone yet.** It has only been tested at phone size on a Mac.

## The story

With 219 photos of a truck, the view from above still fell to pieces. The [build log](BUILD_LOG.md) explains why, and what else went wrong.

## Credits

**Built here:** choosing frames, the checks and messages around each step, the train and test split, the scoring, the camera-count experiment, and the viewer's controls and tour.

**Built on:** two libraries do the hardest steps. [COLMAP](https://colmap.github.io), through `pycolmap` (BSD), finds the camera. [msplat](https://github.com/rayanht/msplat) (Apache 2.0) trains the splats on the Mac's graphics chip. [Spark](https://sparkjs.dev) and [three.js](https://threejs.org) (both MIT, included in `viewer/vendor/`) draw the scene in the browser. The method is from [3D Gaussian Splatting](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) (Kerbl et al., 2023).

**Pictures:** the garden is from [Mip-NeRF 360](https://jonbarron.info/mipnerf360/) (Barron et al., 2022), released under [CC BY 4.0](https://smerf-3d.github.io/#data); the renders here are made from it. The desk video is from the [TUM RGB-D benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) (CC BY 4.0). The phone clips are from the [Spectacular AI smartphone dataset](https://zenodo.org/records/10848124) by Otto Seiskari and Jerry Ylilammi ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). The example clip in `web/` was made smaller, its sound was removed, and a screen on the wall was painted over. The clip, and the frame and scene made from it, stay under that license.

**Website typefaces:** Young Serif and Atkinson Hyperlegible Next (SIL Open Font License).

The code is under the [MIT License](LICENSE).
