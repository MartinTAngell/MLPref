# Water Animation Study

The page of the study "Perceived Realism of Computer-Generated Water Animations" (IRB-FY2027-12013), served at
https://martintangell.github.io/MLPref/.

## What a session is

1. Consent form (`index.html`), in a box with its own scroll bar. "Yes, I agree" unlocks and turns green once the
   form has been scrolled to its end. Declining ends the page; nothing is stored or sent.
2. Part 1: pairs of looping clips, "Which video looks more like real water?"
3. Part 2: the same with a reference clip on top, "Which of the two lower videos looks more like the reference at the top?"
   On a phone held sideways there is no room above the pair, so the reference sits between the two clips and the
   question reads "Which video, left or right, looks more like the reference in the middle?"
4. One optional question on experience with 3D graphics.
5. The responses are sent once, at the end, to [DataPipe](https://pipe.jspsych.org) as `<random code>.csv`.

58 trials, clips of 4.44 s at 960 x 540. All clips of a trial start together and loop together; the answer buttons
unlock after one full loop. Trial order and sides are drawn per participant.

Each clip's decoder is run once ahead of time, while the previous trial is on screen, because the first play of a
video is slow on iOS. The clips of a trial then stay covered until they are confirmed to run together: if they
start more than 60 ms apart they are started again behind the cover, up to three passes.

Phones: a phone held upright is asked to turn sideways; the study continues as soon as it is in landscape. A
viewport lower than 500 px gets a tighter layout. A window that is too small on a computer is asked to be enlarged.

## Files

| file | what |
|---|---|
| `index.html` | the page and the consent text |
| `css/style.css` | layout; neutral greys around the clips |
| `js/app.js` | flow, trial screen, the saved data, the final save |
| `js/syncplayer.js` | synchronised looping playback of two or three clips |
| `js/plan.js` | seeded randomisation of order and sides |
| `js/spec.js` | generated: the trial list and the clip names |
| `media/` | generated: the clips |

`js/spec.js` and `media/` are produced by a build script that is kept outside this repository together with the
key to the clip names. Do not rename or replace clips by hand.

## Testing without saving

Add `?test=1` to the address: the page runs normally, sends nothing, and shows the CSV on the last screen.
With `?test=1` only, `&minview=0.3` unlocks the buttons after 0.3 s (to click through quickly), `&seed=abc` fixes the
randomisation, `&order=mixed` shows one shuffled list instead of two parts, and `&debug=1` prints playback numbers
(how long the clips took to be ready and shown, start passes, offsets between the clips, stalls, download speed)
in a corner.

Locally:

    python3 -m http.server 8000        # then open http://localhost:8000/?test=1

## Saved data

One CSV row per trial. Session columns (repeated on every row): `participant_id` (random), `page_version`,
`build_id`, `test_mode`, `seed`, `order_mode`, `viewport_w`, `viewport_h`, `dpr`, `expertise`, `resumed_count`.
Trial columns: `trial_type`, `task`, `trial_index`, `trial_id`, `block`, `has_reference`, `kind`, `group`, `scene`,
`repeat_of`, `left_file`, `right_file`, `ref_file`, `response` (0 = left, 1 = right), `chose_side`, `chose_file`,
`rt_ms` (from the moment all clips of the trial are playing), `rt_since_display_ms`, `rt_since_enabled_ms`,
`loops_watched`, `time_elapsed`, `trial_viewport_w`, `trial_viewport_h`, `layout` (`pair`, `ref_stack` or `ref_row`),
`video_css_w`, `video_css_h`, `after_resume`.

No name, email, IP address or user agent is collected. Until the final save the answers are kept only in the
tab's `sessionStorage`, so a reload can continue and closing the tab discards them.

DataPipe settings live at the top of `js/app.js` (`DATAPIPE_ID`).
