# Claudio's LEGO Assembly CAD: Step-by-Step Tutorial

Claudio Hernandez Rubio

## Overview

Claudio's LEGO Assembly is a lightweight CAD app for assembling LEGO Technic-style parts and checking how weight is distributed across a build. It was made for an EV robot project, where balance matters when the robot accelerates and brakes.

Unlike Fusion 360 or Onshape, it does assembly only: no extruding and no part design. Its standout feature is the **Forces tab**, which shows center of mass and front-to-back weight balance.

This tutorial covers setup on Windows, the interface, the tools, joints, importing your own models, and the Forces tab.

## Part 1: Download, install and build

1. **Download the source.** On the project's GitHub page, click the green **Code** dropdown, then **Download ZIP**.
2. **Extract it.** Unzip the download to get the project folder.
3. **Move the folder somewhere safe.** The Desktop, Documents or an Apps folder all work.
4. **Open a terminal in the folder.** Right-click the folder and choose **Open in Terminal** (on some systems it is under app extensions or "Show more options").
5. **Run `npm ci`.** Copy the install command from the GitHub page's instructions and run it.
6. **Fix the PowerShell error if it appears.** Windows may block the script because it has no execution exception. Run the execution-policy command from the GitHub page to allow it for this process. This is a standard Windows security setting, not a virus.
7. **Run `npm ci` again.** It should now build, and you will see files in the folder change. It does not take long.
8. **Skip `npm start`.** You don't need it.
9. **Run `npm run package`.** This builds the actual application and takes a minute or two.
10. **Find the app.** When the build finishes, refresh the folder and open **release**, then **win-unpacked**.
11. **Launch it.** Double-click **Claudio's LEGO Assembly.exe** to open the CAD.

## Part 2: Create a project and tour the interface

1. **Pick a theme.** The app opens in light mode; use the toggle at the top right to switch to dark mode if you prefer.
2. **Create a new project.** The home page only lets you create a project at first. Name it (for example, "tutorial") and open it.
3. **Use the library on the left.** It holds the built-in parts: beams, pins, gears, axles, motors and a hub. Click a part to place it. The app places it so it doesn't overlap other parts. More parts are planned, since Technic has many more than are included.
4. **Add a beam.** Click a beam in the library to drop it into the scene.
5. **Edit it in the properties panel on the right.** You can:
   - rename it (for example, "Beam 5 holes")
   - change its color
   - set its position (in millimeters) and angle (in degrees)
   - view its weight. Built-in parts have fixed weights (most beams are about 0.3 g); imported models let you set your own.

## Part 3: Toolbar tools

The main tools sit along the top. (The Editor and Forces tabs are covered later.)

| Tool | What it does |
| --- | --- |
| Select | Click a part to select it. Select several to work with them together. |
| Measure | Click one point on an object, then another, to get the distance in millimeters. Both points must sit on objects; you can't measure through empty space. |
| Move | Drag a part freely. To return it to the origin, set its position back to zero. |
| Rotate | Rotate a part around its axis. To reset, set the rotation back to zero. |
| Exact measurement fields | Type exact position and rotation values at the top of the screen. They mirror the properties panel on the right, just easier to reach. |

## Part 4: Join parts with the Joint tool

The Joint tool builds the assembly and is the most important tool in the app. This example connects a friction pin to a beam.

1. **Add a friction pin and a beam** to the scene.
2. **Open the Joint tool.**
3. **Choose Part A.** Part A is the part that goes *into* Part B, which is what the arrow in the panel shows. Select the pin as Part A.
4. **Choose Part B.** Pick the beam from the viewport (it may already be selected).
5. **Pick the connection points.** Built-in parts already have connectors, such as the beam's holes. For an imported CAD model with no connector defined, use **Pick in viewport** and click the spot where you want the connection.
6. **Set a joint offset if needed.** The offset shifts the connection along an axis (for example, along X).
7. **Enable clipping if the joint is blocked.** The app sometimes reports "joint blocked because of clipping" even when the parts would not actually collide. Turning clipping on lets the joint be created.
8. **Choose a joint type** and create the joint.

**Joint types**

| Type | Behavior |
| --- | --- |
| Fixed | Snaps the part into place, but you can still move it freely afterward. |
| Connector mate | Locks the parts together so they move as one. |
| Revolute, slider and others | Standard in Fusion 360 and Onshape. Here they currently behave as fixed joints and have no simulation. |

## Part 5: Grid snap, capture, import and save

**Grid snap**

1. Turn on grid snap and choose the grid size (for example, 5). Parts then move one grid step at a time.
2. Grid snap applies even when you type values in the properties panel. Entering 3 with a grid of 5 snaps to 5.

**Camera view and capture**

1. Use the default-view button to reset to a clean angle, which is good for screenshots.
2. Click **Capture** to save a screenshot of your current view to a folder you choose (for example, Downloads). The image matches what you see on screen.

**Import your own CAD models**

1. Export your model from Fusion 360 (or other CAD software) as a **3MF** file.
2. Click **Import CAD** and select the file. The model appears in the scene.
3. Open the properties panel and set the model's **weight** in grams. Imported models are the only ones with an editable weight.
4. Use **Pick in viewport** in the Joint tool to define connection points on the imported model.

**Save and export**

1. The app auto-saves, but save often anyway with the **Save** button.
2. Return to the home page to reopen, rename or delete projects (deleting shows a warning), or to start a new one.
3. You can also export a project as **JSON**. It is a plain-text description of everything in the scene, mainly useful for developers.

## Part 6: Check balance with the Forces tab

The Forces tab shows your model's center of mass and a balance scale comparing front weight to back weight. This matters most for moving builds, because uneven weight makes a robot unstable when it accelerates or brakes.

1. **Build your assembly** in the Editor tab and join the parts.
2. **Open the Forces tab.**
3. **Read the center of mass.** The app marks it on the model and measures balance along the front-to-back axis.
4. **Read the balance scale.** It lists the front and back weight in grams. For example, a beam plus a pin might show 1.9 g at the front and 0.3 g at the back. An arrow shows the direction of the imbalance: a longer arrow means more mass on that side.
5. **Adjust the design.** Add or move parts and check the scale again.

**Example:** a robot base has three motors on one side and a small 3D-printed hook on the other. Instead of removing a needed motor or adding a bulky support that gets in the way, you can raise the hook's infill density (or add a printed counterweight) until the scale reads balanced.

**Tip:** don't leave spare parts floating in the scene. Every part in the project counts toward the weight distribution, even if it isn't attached to the model.

## Why use it, and known limitations

**Why it's useful.** It checks weight balance before you print anything. If a 30 g part at 5% infill is facing a 100 g side, you can see that on screen and change the infill (say, to 15%) before wasting print time and filament. Industry tools that measure density and weight distribution can cost around $800 to $1,000 and take a long time to learn. This app trades their depth for speed and simplicity.

**Known limitations**

- Assembly only: you can't extrude or design parts.
- Stray parts in the scene count toward weight distribution.
- Clipping detection can wrongly block a joint; turning clipping on works around it.
- Revolute, slider and similar joints act as fixed joints for now.
- The built-in part library is limited and has no extra Technic parts yet.
- Forces shows a front-to-back comparison but runs no deeper calculations.
