# Calibration

The tracker needs three numbers to model the label as a cylinder, and the
content needs one more to know where the bottle's base is. All are in
millimetres and all can be measured with a ruler and a strip of paper.

| Name | `mindar-image` attribute | URL override | Meaning |
|---|---|---|---|
| Circumference | `circumference` | `?circumference=` | Around the bottle where the label sits. |
| Target width | `targetWidth` | `?labelwidth=` | Physical width of the **compiled** image: the whole label, or the part of it you cropped. |
| Phase | `phase` | `?phase=` | Which column of the compiled image is the front (0 = left edge, 0.5 = centre, 1 = right edge). Values outside 0–1 are allowed. |
| Target centre height | `cylinder-space="targetCenterHeight: …"` | – | Height of the compiled image's vertical centre above the base. |

The studio derives all four from the label size, the crop box and the front line.

## Measuring

**Circumference.** Wrap a strip of paper round the bottle at the label, mark where
it overlaps, unroll and measure. Do not compute it from a catalogue diameter
alone: glass and cans vary by a millimetre or two, and an error of 2 % shows up
as content that slides sideways when you walk round the bottle.

**Label width and height.** From the print file (most PDF viewers show the page
size) or a ruler on a flat label. The label usually does not close the circle;
the gap is real and the cylinder model keeps it (the label spans
`width / circumference × 360°`, e.g. 181 mm on a 188.5 mm bottle = 346°).

**Label bottom.** From the table to the lower edge of the label.

## The anchor frame

What MindAR reports for a target is an anchor with its origin **on the label
surface**, at the front column, at the compiled image's vertical centre. One
anchor unit is the compiled image's width (MindAR bakes the target's pixel width
in as the scale), +X runs along the label, +Y up, +Z out of the label towards the
camera, so the bottle axis is one radius behind the origin.

`cylinder-space` turns that into a frame you can author in:

```
origin: on the bottle axis, at the base (the table)
units:  millimetres
+Y:     up the axis
+Z:     out through the front column
+X:     to the right when you face the front
```

so a model at `position="0 0 75"` stands on the table 75 mm in front of the
axis, and wrapping it in `rotation="0 30 0"` moves it 30° to the right round
the bottle.

## Symptoms of a wrong number

| Symptom | Likely cause |
|---|---|
| Content drifts sideways as you walk round the bottle, more the further you go | Circumference or target width off (their ratio sets the arc). |
| Content sits at the right place from the front but turns too much or too little | Same: the arc angle is wrong. |
| Content is consistently rotated round the bottle | Phase (front column). |
| Content floats above or sinks into the table | Target centre height (check label bottom and the crop's vertical position). |
| Content is the wrong size | Target width (it is the unit of the anchor). |

Use the URL overrides to try values on a phone without re-exporting, then put
the working values back into the studio.
