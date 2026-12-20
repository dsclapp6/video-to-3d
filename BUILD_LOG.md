# Build log: Video to 3D

How the project came together, what went wrong, and what it taught me. To run it, see the [README](README.md).

## The idea

Walk around something with a camera and you have seen it from a few hundred places. A Gaussian splat turns those pictures into a cloud of small, soft, colored blobs. Once the blobs look right from every place you stood, you can look at them from places you didn't.

Two things have to be solved, in order. First, where was the camera for each picture? Then, what arrangement of blobs explains all the pictures at once?

## Choosing the tools

Most splatting software expects an NVIDIA graphics card. This Mac has none. Two packages do the hard parts and install without compiling anything: COLMAP, which finds the camera, and msplat, which trains the blobs on Apple graphics chips. The viewer draws with a library called Spark. What is built here is everything around them: choosing frames, the checks and messages, keeping the test photos separate, scoring, the experiment, and the viewer's controls.

The plan is to write my own trainer next and race it against msplat on the same photos. It only takes over if it is at least as good.

## How it works, in everyday terms

Imagine someone hands you 200 photos of a room, shuffled. You could still work out roughly where each was taken. The lamp is left of the window in this one and right of it in that one, so the photographer must have moved. COLMAP does that with thousands of small details at once. It ends up with a position for every photo, plus a thin cloud of dots where the details are.

Then each dot becomes a soft blob of color. The program draws the scene from where a photo was taken, compares it with the photo, and nudges every blob to shrink the difference. It does that 7,000 times, splitting blobs where more detail is needed and removing ones that don't help.

![The photos, where each was taken, and the finished scene](docs/how-it-works.jpg)

## What went wrong

### The viewer broke because of a clean-up

I removed some comment lines from the Spark library to quiet a browser warning. It stopped loading. The original file went back in, and the browser still failed, because it had kept the broken copy. The local server now tells the browser never to reuse old files.

### "110 degrees from the nearest photo"

The viewer shows how far you are from the nearest training photo, as a warning about how much to trust the picture. It claimed 110 degrees for a spot that was clearly close. It was counting the tilt of the camera, as if turning your head sideways meant standing somewhere else. Comparing only where the cameras point gave 41.

### Scores that could have been cheating

The test only means something if the model never sees the test photos. So those photos are not copied into the training folder at all. One leak remains, on purpose: the camera positions were worked out using every photo, test photos included. That makes the few-camera results look better than they would in real life, so [the write-up](docs/how-many-cameras.md) says so, and a second check measures how many cameras could be placed without that help.

### A number that couldn't tell blurry from plain

Blurry video is the most common reason for a bad scene, so I wanted to refuse it up front. The sharpness score couldn't do it. Some sharp photos of a plain playroom scored 56, while badly smeared photos of a living room scored 69. A blank wall has few edges even in perfect focus. So a low score now gives a warning and carries on. The message that really helps comes later, when the program knows which frames it failed to line up and can name the seconds to film again.

### It only installed on my machine

Downloading the demo photos failed with a security error, because Python's own Mac installer comes without the list of certificates it needs to trust websites. The trainer also only exists for two versions of Python. Anyone else would have hit both on the first try. The launcher now checks the Python version and says what to install, and the download brings its own certificates.

### A chart that nearly told the wrong story

I wrote down that 12 cameras around the truck means one every 30 degrees. Then I found that the photographer had walked around it more than two and a half times, so evenly spaced photos along the walk are not evenly spaced around the truck. Measured properly, 30 degrees is the average, but the largest hole is 61 to 75 degrees.

### Two scenes were not enough to draw a conclusion

After testing a truck and a playroom, I had written that about 50 photos were needed and that views from above always fail. Then I ran a third scene, a garden, and both claims turned out too strong. It looked believable from 24 photos, and it held up from above. The difference was the photographer: the garden was shot from several heights, the truck only from head height. The conclusions now say what holds for all three.

### Training longer made it worse

With 3 to 12 photos of the truck and playroom, the score peaked early and then fell. The blobs were memorizing the few photos they had, at the expense of everywhere else. Stopping early would gain about 1 decibel, which isn't enough to rescue them.

## What surprised me

- More photos along the same path do not buy views from above. Photos from another height do. With 219 photos of the truck, taken from head height, the view from 50 degrees higher still falls apart.
- With 3 or 6 photos, the hardest part often isn't the blobs. In two of the three scenes, the software usually couldn't even work out where the cameras were.

## What's next

- Write my own trainer, and measure it against msplat on the same scenes.
- Try it on real phone video, which is larger and often filmed upright.
- Film the same thing with several cameras at once, so that moving people can be captured too.
- Repeat the test with a method designed for very few photos. This one is the standard recipe.
