# Build log: Video to 3D

How the project came together, what went wrong, and what it taught me. To run it, see the [README](README.md).

## The idea

Walk around something with a camera and you have seen it from a few hundred places. A Gaussian splat turns those pictures into a cloud of small, soft, colored blobs. Once the blobs look right from every place you stood, you can look at them from places you didn't.

Two things have to be solved, in order. First, where was the camera for each picture? Then, what arrangement of blobs explains all the pictures at once?

## Choosing the tools

Most splatting software expects an NVIDIA graphics card. This Mac has none. Two packages do the hard parts and install without compiling anything: COLMAP, which finds the camera, and msplat, which trains the blobs on Apple graphics chips. The viewer draws with a library called Spark. What is built here is everything around them: choosing frames, the checks and messages, keeping the test photos separate, scoring, the experiment, and the viewer's controls.

The first website was different. Neither package runs in a browser, so it had its own camera tracker, trainer and 3D view, written from scratch. The site today only shows scenes that the Mac program made, and of that code it keeps the 3D view.

## How it works, in everyday terms

Imagine someone hands you 200 photos of a room, shuffled. You could still work out roughly where each was taken. The lamp is left of the window in this one and right of it in that one, so the photographer must have moved. COLMAP does that with thousands of small details at once. It ends up with a position for every photo, plus a thin cloud of dots where the details are.

Then each dot becomes a soft blob of color. The program draws the scene from where a photo was taken, compares it with the photo, and nudges every blob to shrink the difference. It does that 7,000 times, splitting blobs where more detail is needed and removing ones that don't help.

The [README](README.md#how-it-works) shows a picture of each step.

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

## Making it work in a browser

*This part is about the first website. It built a scene from your own video inside the page, and it has since been replaced.*

The website had to do in seconds, while you film, what the Mac program does in minutes afterwards. These are the things that went wrong on the way.

### The camera path curled up and died

The first tracker followed small details well, then lost the camera for good. Each small error made the map a little worse, and the worse map made the next error bigger. Its guess about the lens ran away too. Details that disagree with the rest are now dropped or measured again, and the lens is held close to that of a typical phone.

### Phones bend their pictures

The errors that were left had a pattern: they depended on the row of the picture. A phone reads its picture one row at a time, so if it moves during that time, the top and bottom are seen from different places. The tracker now works out that motion for every frame and straightens the picture. On shaky frames the typical error fell from 2.50 to 0.86 pixels.

### It worked on files and failed on a live camera

With a saved video, every frame waits its turn. A live camera doesn't wait, so a slow device misses frames, and the picture jumps further between the ones it gets. On one test clip the tracker then never got started at all. I first blamed the bent pictures and added a correction, but it barely changed the error. The real causes were simpler. The search started from where each detail used to be, and the allowed error didn't grow with the size of the picture. Now the jump of the whole picture is measured first. I took the needless correction out again. All four test clips now start, even with two out of three frames missing.

### Every frame was the first frame

One test run failed on a clip that had just worked. The test server couldn't jump to the middle of a file, so the browser handed over the first frame 289 times without complaining. The site now loads the whole clip before reading it, and stops with a message if a video can't be read frame by frame.

### Which way is up

Turning a finished scene made it lean like a ship. I had taken "up" from the top of each picture, but people tilt the phone down at what they film. The left and right sides of a phone stay level much better. In a test with a camera tilted 34 degrees down, the error went from 23.5 degrees to 0.9.

### A password in the background

The example clip had a screen on the wall that scrolled past a Wi-Fi name and password. The clip is public, but that is no reason to spread it. Covering it frame by frame would have been slow, so I used the tracker: it knows where the camera was, so the screen only had to be placed in 3D once. Then it could be painted over in every frame, and it is a blank screen in the 3D scene too. The plant scored 3 dB higher afterwards, only because a blank screen is easier to copy, so the score I give is from the original clip.

### The results are not the same every time

On the shaky clip, some runs lost the camera for a third of the video and another lost it for 1%. Even on a steady clip the angle error was 1.6 degrees in one run and 3.3 in the next. I had first written down the good number. The README gives the larger one.

### Four phone clips, and one bike on its side

The Mac program had only seen older test footage, so I ran it on the same four phone clips as the website. It placed all 200 frames of each one, even the shaky clip. Three scored 29.1 to 31.3 decibels and the shaky one 25.9. The bike scene came out sharp but lying on its side, because the phone was turned and the file didn't say so. The shaky clip, of a coffee machine, had the same problem.

The Mac viewer now finds "up" the way the website does, using the same code: from the left and right sides of the pictures, which stay level when you tilt the phone down. That doesn't cure the bike, because nothing in the file says which side of the picture is the top. So it also has the website's **Turn upright** button, and one click fixed both scenes. At first the browser remembered the turn, but a browser keeps a separate memory for each port, and a second viewer opens on another port. So the turn is now saved in the scene's own folder.

A script repeated all four phone results. Its first two runs died because the site with the clips was busy or went silent halfway, so downloads now try again. The full run then landed within 0.1 decibels of the first scores on every clip, and the README gives the new ones.

### The checks passed on broken code

I planted 12 faults in copies of the code, one at a time, to see if the self-checks noticed. They missed 5. The worst one left the test photos' cameras in the training set, which could make every score look better than it is. I then compared the training folder behind every published score from the Mac program with its test photos, and none overlapped. The checks now catch all 12, and training stops if a test photo gets in.

### The page was a long document

The first website had the scene on top and then a filming guide, a table of scores and a list of limits. Almost none of that helped anyone try it. Now the scene fills the screen, and it arrives as loose gold dots that drift together into the garden. A new scan grows out of the same dots. The explanation became one handle to drag: a video frame comes apart into dots, and the dots settle into a 3D scene.

For the handle to work, the scene has to line up exactly with the frame. So I scanned the example clip again and kept the frame together with the place its camera stood. The rest moved to a short About page.

Testing the new page turned up two faults. The message for browsers without 3D graphics was wiped a moment after it appeared, and an arrow key moved the handle by a hundredth, which you could hardly see.

### One drag and the plant fell apart

A finished scan looked good until you touched it. A normal sideways drag swung the view far past anywhere the phone had been, where the computer had only guessed, and the plant turned to mush. So the page now knows where the phone was. Near the filmed path you move freely. Further out each drag does less, until it stops, and when you let go the view eases back. The limit comes from the scan itself: about a quarter of the width of the walk, and about 14 degrees of turn. I picked those by looking at rows of pictures from four scans, taken further and further out.

### Black edges

The limit on dragging had a blind spot. It measured how far you were from the filmed path, but never whether the footage filled your screen. A phone films a 4:3 picture and a laptop window is much wider, so even the first view showed black gaps and smears at the sides.

I colored every pixel by whether at least three photos had shown that spot from nearly the same direction. On the office kitchen clip, more than half of the outer edge failed at the first view, and most of it did after an ordinary drag.

Now the first view is as wide as the footage allows and no wider. When you move, the view zooms in just enough to keep unfilmed parts off the screen, and moving gets harder only when that stops helping. Blobs that few photos saw are faded out. Any gap left shows a blurred wash of the scene's own colors instead of black.

My first version of this was too strict: the edges were clean, but you could hardly move. The small zoom is what fixed that.

A tall clip on a wide screen now looks zoomed in, because a tall strip is all there is to fill it.

I also tried fixing the training itself. Phones brighten and darken as they move, so I gave each photo its own brightness correction. On four clips, with every eighth frame hidden from training, the hidden frames scored between 0.1 dB worse and 0.4 dB better. That is no real change, so I took it out.

The page now checks a clip before the long wait. A clip under 4 seconds, a very dark one, or one where the camera hardly moves gets a one-line reason within a second. A clip where the camera never starts moving sideways stops at 40%.

My first version also stopped any clip that had lost the camera for 40% of the way in. A desk video I had not used for tuning was turned away by that, even though the old code went on to finish it with only 20% lost. That check now waits until the end.

### Pretending to scan my own room

Before calling it finished, I followed the steps from the start, as someone with a new video would. The website used only the first minute of a longer video and never said so, while the filming guide asked for more. While filming, nothing told you when you had enough. And the README showed a command, but not how to get the video from the phone to it. The page now says when only the first minute is used, and points to **Finish now** once it has 40 views. The README has the steps in order.

## Starting the website over

### What people saw first

The first website asked you for a video. A visitor without one got a garden and a lot of explaining. With a video, you waited a minute and got a scene that was clearly softer than what the Mac program makes: 24.3 to 25.5 decibels on steady phone clips, against 29.1 to 31.2. All the work went into the part that looked worst.

So the page now shows finished scenes next to the videos they came from. They are trained on the Mac with more steps, more frames and larger pictures than a browser could manage. The camera tracker and the trainer for the browser are gone. The 3D view stayed.

### Making it obvious that the scene came from the video

A 3D scene alone could have been modeled by hand. So the two are tied together. Play the video and the 3D camera follows the filmed path. Drag the scene and the video jumps to the nearest filmed moment. For that to be convincing the two pictures have to match to the pixel, so the clip is first straightened with the lens that was worked out along the way.

### Never showing the bad side

The old limits on dragging tried to work out which parts of the view had been filmed well enough. The new rule is simpler. Every view is pulled back toward the filmed views around it, weighted by how close they are. Drag away from the path and you slide along it. A check drags in eight directions from many places in every scene and measures the distance to the nearest filmed view.

### Up, again

The way of finding "up" from the left and right sides of the frames failed on the teapots. The person filming hardly walked around them, so the sides of the frames pointed in nearly the same direction, and that fits any amount of tilt. The answer was off by about 55 degrees. The tops of the frames now settle such a case. I chose how much they count by comparing the result with the table top, which is known to be level. That leaves 7 degrees.

### The scene that stopped growing

Training should turn some 30,000 dots into several hundred thousand. The first run of the tea trolley sat at 14,994 for thousands of steps, and shrank before that. The new scenes were set to one plain color per blob to keep the files small. I ran short tests that changed only that setting. With plain color the count stuck at 27,219. With the full color model it kept rising. So the fault comes with that one setting in the training library. The way around it is to ask for the next color model up and never switch it on. The colors stay plain, and after 2,500 steps the scene had 158,780 blobs.

### Finding a room

A stranger tried the old page with a flat to let in mind and wanted a real room to walk through. Open recordings of rooms that may be republished are rare. The best was a set from Finland for testing 3D reconstruction, with ten rooms recorded on an iPhone. The lounge in it has sofas, armchairs and full bookshelves. It is a set of photos the app took during the walk, so the "video" on the page is those photos in order, and the page says so.

### The fog

The finished lounge looked crisp in the training program and foggy on the page. Until then I had only scored the training program's pictures. So I had the page draw the same 53 hidden frames and scored those as well: 19.3 decibels, against 25.0.

Part of it was the file. It had room for 700,000 of the 3 million blobs, and picking the most visible ones left out most of the small, sharp ones. Training now adds blobs more sparingly. The lounge ends with about 600,000, nearly all of them fit, and the training program's own score hardly changed.

The rest was one missing line in the code that draws the scene. A flat screen stretches things near its edge. The page applied that stretch to blobs far outside the picture too, where it grows without limit, so a cushion beside the camera could cover the whole view in a thin haze. Hiding everything close to the camera cleared some views and tore holes in others. Limiting the stretch to a little past the edge of the picture fixed all of them: 24.7 decibels, against 24.9 in the training program.

The concert stage was still 3 decibels short. The training program softens every blob a little more than the page did, which shows when most blobs are smaller than a pixel, as they are from a drone. And a seventh of its color values were brighter than the file could hold. With both fixed the page scores 30.0, against 30.8.

The lounge had one more problem. The walk passed many places only once, and every eighth photo was kept out for scoring, so playing the clip ran into smears exactly where those photos were missing. The lounge on the page is therefore trained a second time on all of its photos, after the scoring is done.

### Letting go of the leash

Someone who tried the new page found it hard to believe the scenes were 3D, because they could hardly move. The rule allowed 6 percent of the distance to the subject, the same in every scene. So I drew each scene from further and further off its path and looked for the point just before it broke. The stage still looks good from about half that distance above where the drone flew. The teapots break quickly below, where the camera drops under the edge of the table. Each scene now has its own limit for sideways, up and down. My first limit for looking down on the trolley was too generous. In the browser the drag stretched past it into smears, so I lowered it, and later the sideways limit too, from 25 to 10 percent.

The camera also swings off the path by itself when a scene opens, when the video is paused and when it ends.

### A better room

The lounge was the weakest scene, with a milky floor and smeared edges. I looked for another real home with a license that allows republishing, and found four in the dataset made for the Zip-NeRF paper. The living room of the flat in Berlin has shelves full of books, plants and a bicycle on the wall.

Its photos were taken one by one, and neighbors in the list often look in different directions. Played in that order they jump around. The program now sorts them by where the camera stood and where it pointed, so the clip moves through the room. Finding the cameras took 1 hour and 48 minutes, because without a filmed path every photo has to be compared with every other one.

On views it never saw, the page scores 25.4 decibels, against 24.8 for the lounge. The scores come from different rooms, so they say little about each other. The difference is plain to see, though, and the lounge is gone.

## What surprised me

- More photos along the same path do not buy views from above. Photos from another height do. With 219 photos of the truck, taken from head height, the view from 50 degrees higher still falls apart.
- With 3 or 6 photos, the hardest part often isn't the blobs. In two of the three scenes, the software usually couldn't even work out where the cameras were.

## Your own scene

The viewer could only show four scenes. It now opens `.ply` and `.splat` files from your device. These files don't say which way is up, so there is a button that turns the scene. `check-web.mjs` writes a small file, reads it back and compares.

## What's next

- Try the website on real phones. So far it has run at phone size on a Mac, not on a phone.
- Film the same thing with several cameras at once, so that moving people can be captured too.
- Repeat the test with a method designed for very few photos. This one is the standard recipe.
