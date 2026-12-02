# BenchCAD

BenchCAD is a robot assembly workspace for viewing Fusion 360 exports, arranging a starter set of Technic-style parts, aligning connector points with joints, and measuring distances on model surfaces.

## Windows desktop app

The Windows installer is named `BenchCAD-Setup-<version>.exe`. A version tag (`v*`) builds the installer and attaches it to a GitHub Release. You can also run the **Build BenchCAD for Windows** workflow manually and download the installer artifact from its run.

To run from source, install Node.js 24 or later, then run:

```powershell
npm ci
npm start
```

To build the installer locally:

```powershell
npm run package:win
```

The installer is written to `release/`. The packaged app serves its UI locally and does not require a separate web server. Three.js and the STEP importer are still loaded from jsDelivr, so an internet connection is required.

The installer is not code-signed, so Windows may show a SmartScreen warning the first time you run it.

## Run in a browser

Serve this folder with any static HTTP server and open `index.html` in a modern browser. For example, with Python installed:

```powershell
python -m http.server 8000
```

Browser modules should be served over HTTP rather than opened as a `file://` URL.

## Importing Fusion 360 designs

Export a design from Fusion 360 as **STEP** (`.step`/`.stp`) for solid CAD geometry, or as **STL**, **OBJ**, **3MF**, **GLTF**, or **GLB**. Native `.f3d` project files are not supported; export a neutral format from Fusion first. Drag files into the viewport or use **Import CAD**.

## Assembly features

- Add starter Technic-style beams, pins, axles, a gear, an angular motor, and a hub from the parts library.
- Rename and recolor selected parts in the Inspector; the updated names and colors carry through joint labels, copied parts, and assembly metadata export.
- Built-in friction pins seat on their center plane when joined to beam holes. A second beam automatically uses the opposite pin side, keeping the beams face-to-face without clipping; optional X/Y/Z offsets still apply afterward.
- Select parts with a thin yellow outline. Shift-click to select a group, then copy and paste the selected parts and their internal joints with Ctrl/Cmd+C and Ctrl/Cmd+V or the viewport toolbar.
- Move and rotate selected parts with viewport gizmos or exact position/rotation fields. Enable adjustable grid snapping in the viewport toolbar to constrain movement and position entries to a chosen millimeter increment.
- Parts are placed apart by default and cannot overlap during transforms, paste, or joint placement unless **Allow clipping** is enabled in the viewport toolbar.
- Hover over circular features to reveal and select their centered mate connector; click any other model surface to place a custom connector. Connect them with fixed, revolute, slider, pin, or axle joints. Part A moves to Part B, with X/Y/Z offsets in part A's local frame. Joints establish an initial placement; they are not yet a persistent kinematic constraint solver.
- Measure between two points on visible geometry; distances are shown in millimeters.
- Switch between light and dark workspace themes.
- Capture presentation-ready 1080p, QHD, or 4K PNG images with a clean background and optional joint markers.
- Download assembly metadata JSON. It records parts, mate points, transforms, and joint offsets; imported CAD geometry itself is not embedded.

## Dimension scope

Beam geometry follows the nominal 8 mm Technic hole pitch; beams use 4.8 mm nominal holes and 7.8 mm thickness. Library entries for motors and hubs are simplified visual envelopes, not manufacturer CAD models. This starter library is not an exhaustive catalog of every Technic component. Check fit-critical dimensions against the physical LEGO part and treat imported CAD as the source of truth.

STL, OBJ, and 3MF are interpreted in millimeters; glTF/GLB geometry is converted from its standard meter units to millimeters. STEP imports request millimeter units from the browser CAD importer. Confirm exports with unknown units before relying on measurements.
