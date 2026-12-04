# Claudio's Lego Assembly

Claudio's Lego Assembly is a robot assembly workspace for viewing Fusion 360 exports, arranging a starter set of Technic-style parts, aligning connector points with joints, and measuring distances on model surfaces.

## Windows desktop app

The Windows installer is named `Claudios-Lego-Assembly-Setup-<version>.exe`. A version tag (`v*`) builds the installer and attaches it to a GitHub Release. You can also run the **Build Claudio's Lego Assembly for Windows** workflow manually and download the installer artifact from its run.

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

- Start from a project home screen, then save, reopen, rename, and delete multiple local projects. Saved projects preserve imported geometry, part transforms, connectors, and joints on this device.
- Add starter Technic-style beams, pins, axles, a gear, an angular motor, and a hub from the parts library. Starter geometry is lightweight and approximate; import manufacturer or Fusion 360 CAD files for exact real-world part geometry.
- Open the **Simulate** tab to run a real-time Rapier physics simulation of the assembly (engine loaded from a CDN, so internet is required). It shows the center of mass, a per-part weight heatmap, the support polygon with tip-over margin, per-support loads, and velocity/energy readouts. Joints are honored; Start, Pause, Reset, Push, gravity and drop height are adjustable, and part positions are restored when you leave the tab.
- Review assembly mass in the **Forces** workspace tab. Library parts have nominal gram weights; select an imported model in the Inspector to enter its weight in grams. The view shows gravity arrows and an estimated front/back center-of-mass offset. Weight values are saved with projects and included in assembly metadata exports.
- Rename and recolor selected parts in the Inspector; the updated names and colors carry through joint labels, copied parts, and assembly metadata export.
- Built-in friction pins seat on their center plane when joined to beam holes. A second beam automatically uses the opposite pin side, keeping the beams face-to-face without clipping; optional X/Y/Z offsets still apply afterward.
- Select parts with a thin yellow outline. Shift-click to select a group, then copy and paste the selected parts and their internal joints with Ctrl/Cmd+C and Ctrl/Cmd+V or the viewport toolbar.
- Move and rotate selected parts by dragging viewport gizmo handles or entering exact position (mm) and rotation (degrees) through the Exact dialog or Inspector fields. Enable adjustable grid snapping in the viewport toolbar to constrain movement and position entries to a chosen millimeter increment.
- Parts are placed apart by default and cannot overlap during transforms, paste, or joint placement unless **Allow clipping** is enabled in the viewport toolbar.
- Hover over circular features to reveal and select their centered mate connector; click any other model surface to place a custom connector. Each joint type has a short description in the joint selector. Connect parts with fixed, connector mate, revolute, slider, pin, or axle joints. Part A moves to Part B, with X/Y/Z offsets in part A's local frame. Connector mate keeps linked parts moving as one rigid group; other joint types currently establish initial placement only.
- Measure between two points on visible geometry; distances are shown in millimeters.
- Switch between light and dark workspace themes.
- Capture presentation-ready 1080p, QHD, or 4K PNG images with a clean background and optional joint markers.
- Download assembly metadata JSON. It records parts, mate points, transforms, and joint offsets; imported CAD geometry itself is not embedded.

## Dimension and weight scope

Beam geometry follows the nominal 8 mm Technic hole pitch; beams use 4.8 mm nominal holes and 7.8 mm thickness. Library entries for motors and hubs are simplified visual envelopes, not manufacturer CAD models. This starter library is not an exhaustive catalog of every Technic component. Check fit-critical dimensions against the physical LEGO part and treat imported CAD as the source of truth.

Library weights are approximate nominal estimates for the modeled part types, not verified weights for every LEGO element or variant. Imported models default to 0 g until a weight is entered. The forces view treats each part's mass as uniformly distributed over its model bounds and estimates front/back balance along +Z; it does not simulate support geometry, joints, or actual tipping.

STL, OBJ, and 3MF are interpreted in millimeters; glTF/GLB geometry is converted from its standard meter units to millimeters. STEP imports request millimeter units from the browser CAD importer. Confirm exports with unknown units before relying on measurements.
