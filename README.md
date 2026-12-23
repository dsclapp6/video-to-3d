# Video to 3D

Turns an ordinary video of a place into a 3D scene that you can move around in.

<a href="https://splat.darioushclapp.com"><img src="docs/page.jpg" alt="The website. On the left a photo of a living room, on the right the 3D scene made from 227 such photos, seen from the same place." width="100%"></a>

**Try it: [splat.darioushclapp.com](https://splat.darioushclapp.com).** The page shows four finished scenes next to the videos they were made from. Drag a scene and the video jumps to the nearest filmed moment. Play the video and the 3D camera follows the path it was filmed along.

You can also open a scene file of your own in the page, a `.ply` or `.splat` of up to 4 million splats. It stays on your device.

The biggest limit: a scene is only sharp close to where the camera went.

## How it works

| | |
|---|---|
| <img src="web/steps/frames.jpg" alt="Nine frames from the video, taken from different sides."> | **1. Pick the sharpest frames.** The video is cut into equal time slots and the sharpest frame of each one is kept. |
| <img src="web/steps/matches.jpg" alt="Two frames next to each other, with lines between the details that appear in both."> | **2. Find the same details again.** Small details are recognized in many frames. How they shift from one frame to the next shows how the camera moved. |
| <img src="web/steps/path.jpg" alt="Thousands of colored points in the shape of the scene, with a blue line for the path of the camera."> | **3. Work out the camera's path.** One path and one position for every detail have to explain all the frames together. This is called structure-from-motion. |
| <img src="web/steps/halves.jpg" alt="One view. The left half is a frame of the video and the right half is drawn from the 3D scene."> | **4. Grow the scene.** Each point becomes a small, soft blob of color, called a Gaussian splat. The blobs are moved, resized and multiplied until they match the frames. Left is a real frame that was kept out of this step, right is the finished scene. |

## Try it on your own video

You need a Mac with Apple silicon (M1 or newer), macOS 14, and [Python](https://www.python.org/downloads/) 3.12 or 3.13.

```bash
git clone https://github.com/dsclapp6/video-to-3d.git && cd video-to-3d
./splat my_room.mov
```

1. Film the place, following the [guide below](#filming-guide), and AirDrop the video to your Mac.
2. In Terminal, type `./splat ` with a space after it, drag the video in, and press Return.
3. When it is done, the scene opens in your browser.
4. Lying on its side? Press **Turn upright**. To come back another day, run `./splat --view` and the video's name.

The first run installs what it needs into the project folder. A second video with the same name replaces the first scene, so add `--name` to keep both.

| Command | What it does |
|---|---|
| `./splat my_photos/` | Use a folder of photos instead, iPhone HEIC included |
| `./splat --view my_room` | Open a finished scene again |
| `./splat my_room.mov --iters 30000 --frames 230 --size 1600` | The quality of the scenes on the website. The default is 7,000 steps, 200 frames and 1,000 pixels, which is much faster |
| `.venv/bin/python make_site.py` | Build the website's scenes again, downloads included |
| `.venv/bin/python check.py` and `node check-web.mjs` | Run the fast self-checks |
| `.venv/bin/python docs/desk_test.py` | Repeat the desk-video results below (downloads 27 MB) |

In the viewer, press **Play tour**, or drag to look and use W A S D to move. A slider jumps to any frame, and a checkbox lays the real picture over the scene.

### What you get

`scenes/my_room/splat.ply` is the finished scene, in the common .ply format for Gaussian splats, usually 30 to 70 MB. The viewer on your Mac opens it. To share it, send that file: free viewers such as [SuperSplat](https://superspl.at/editor) open it in a browser.

### Filming guide

1. **Walk, don't turn on the spot.** Depth comes from seeing the same thing from two places.
2. Go around the edge facing inward, slowly, for 60 to 90 seconds. Do it again at another height, and end where you began.
3. Use plenty of light. Blur is the most common cause of a poor scene.
4. Keep people, pets and screens still or out of the shot. Bare walls, mirrors and windows are hard, so leave some clutter in view.
5. On an iPhone, turn HDR video off, stay on the 1x lens, and hold a finger on the screen to lock focus.

If part of a video can't be lined up, the program names the seconds to film again.

## The website

[web/](web/) is a static page with no libraries and no build step. `make_site.py` prepares everything it shows with the same code as the Mac program, and nothing is corrected by hand.

- **One color per splat.** The scenes on the page are trained without the extra data that lets shine change as you move. That makes the files several times smaller.
- **One lens for both pictures.** The clip is straightened with the lens that was worked out in step 3, so the clip and the scene line up exactly.
- **Fewer comparisons.** The three videos are one continuous shot each, so a frame is compared with its neighbors, and every fifth frame with every other fifth one, which still notices when the camera returns to a place.
- **The camera stays near where it was filmed.** Every scene has its own limit for how far a view may go sideways, up and down from the filmed ones. I picked the limits by looking at each scene from further and further away. A drag past the limit stretches and springs back. `check-web.mjs` drags in every direction from many places in every scene and measures how far a view can get from a filmed one.
- **A swing shows the depth.** When a scene opens, when the video is paused and when it ends, the camera swings a little off the filmed path. It stops at a touch, and it stays off for people who ask their system for less motion.

**The living room is a set of photos.** They were taken one by one from all over the room, and there is no video of it. `make_site.py` uses 227 of them and puts them in an order that moves smoothly from each one to the next. The page plays them at 3 a second.

**How the clips were chosen.** They had to have a license that allows republishing, differ from each other, and be filmed by someone who moves around the subject. I left out clips with blurry or sideways footage and one that shows a Wi-Fi password. So these scenes show what the program does with good footage. The desk video in the table below is an older, harder test.

To run it yourself, use `python3 -m http.server -d web` and open `localhost:8000`.

## Accuracy and limits

| Test | Compared with | Result |
|---|---|---|
| Living room, 227 photos | 29 photos it never saw | 25.4 dB PSNR, 0.858 SSIM (training program: 25.5) |
| Tea trolley, 13 s | 29 frames it never saw | 30.7 dB, 0.903 (31.0) |
| Teapots, 15 s | 29 frames it never saw | 31.0 dB, 0.907 (31.3) |
| Concert stage, 65 s | 29 frames it never saw | 30.0 dB, 0.898 (30.8) |
| Handheld desk video, 87 s, 640x480, default settings | 25 frames it never saw | 26.4 dB PSNR, 0.915 SSIM |
| Same video: path of the camera | Motion capture, 22 m walk | 7.6 cm typical error, 17 cm worst |

The first four rows score what the website draws, after its smaller file format. The training program's own score is in brackets. The living room on the website was then trained once more on all of its photos, because many places are in only a few of them. That version has no score, since no photos were left to test it with.

PSNR measures how far off the colors are, in decibels. Below 20 looks wrong and 25 to 30 looks good. SSIM measures whether edges and texture match, and 1 is identical. In every test the held-out frames still helped find the camera. The camera-path error is after matching scale, position and start time, which video alone can't give.

- **Anything that moves** while you film turns into smears.
- **Shiny, see-through or blank surfaces** confuse step 2.
- **A video filmed with the phone turned can open on its side.** Press **Turn upright** until it stands; the viewer remembers.
- **There is no real size.** Video can't tell a room from a doll's house.
- **It needs many viewpoints.** The three places I tested took 24 to 50 photos to look believable, taken all the way around. [The full test](docs/how-many-cameras.md) has the scores.

## The story

The [build log](BUILD_LOG.md) tells how it came together and what went wrong. An earlier version of the website turned your own video into a scene inside the browser. It worked, but the scenes were visibly softer than these, so it was taken out.

## Credits

**Built here:** choosing frames, the checks and messages around each step, the train and test split, the scoring, the camera-count experiment, the Mac viewer's controls and tour, and all of the website, including its file format and the code that draws the splats.

**Built on:** two libraries do the hardest steps. [COLMAP](https://colmap.github.io), through `pycolmap` (BSD), finds the camera. [msplat](https://github.com/rayanht/msplat) (Apache 2.0) trains the splats on the Mac's graphics chip. [Spark](https://sparkjs.dev) and [three.js](https://threejs.org) (both MIT, included in `viewer/vendor/`) draw the scene in the Mac viewer. The method is from [3D Gaussian Splatting](https://repo-sam.inria.fr/fungraph/3d-gaussian-splatting/) (Kerbl et al., 2023).

**Videos:** the living room is from the [Zip-NeRF dataset](https://smerf-3d.github.io/) by Jonathan Barron and others ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The tea trolley and the teapots are from the [Smartphone Dataset](https://zenodo.org/records/10848124) by Otto Seiskari and Jerry Ylilammi ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)). The concert stage is from [JB3D](https://zenodo.org/records/22787920) by Hermann, Böhmer, Hinz and Weinmann ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), sped up three times. The scenes and pictures made from the phone videos stay under CC BY-SA 4.0. The desk video is from the [TUM RGB-D benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset) (CC BY 4.0). The website's typeface is Mona Sans (SIL Open Font License).

The code is under the [MIT License](LICENSE).
