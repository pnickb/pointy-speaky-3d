# Manual test checklist: perf-refactor

Run `npm run dev`, open http://localhost:5173 in a normal browser window, and keep the
browser console open (F12) so you see any red errors. Your saved Starlink catalog loads
automatically.

Note anything that looks wrong, feels slow, or differs from before.

## 1. Startup
- [ ] The list shows "Loading saved satellites…" briefly, then all 11,187 satellites.
- [ ] Your previous selection and display toggles come back as you left them.
- [ ] No red errors in the console.

## 2. Satellite list
- [ ] Scroll the list fast with the mouse wheel or trackpad, top to bottom: smooth, no blank gaps.
- [ ] The last satellite in the list can be reached by scrolling.
- [ ] Type in the search box: the list filters as you type, and typing stays responsive.
- [ ] Click a row: it highlights and the right panel shows that satellite.
- [ ] Shift-click a second row: every row in between is highlighted (and only visible rows).
- [ ] Ctrl/Cmd-click rows to add or remove them from the highlighted set.
- [ ] Right-click a row: the menu appears (Create group / Delete). Press Escape or click away to close it.
- [ ] Click a color dot: the palette opens under that row; pick a color and the dot, map point and track change.
- [ ] With several rows highlighted, the bar's Loc / Track / Circle switches toggle them all.
- [ ] "✕ Delete N" asks for confirmation (press Cancel unless you want to delete).
- [ ] Create a group from highlighted rows, collapse and expand it, rename it (double-click), then disband it.

## 3. Globe
- [ ] Satellites with Loc on move smoothly, with no stutter or jumps.
- [ ] Zoomed all the way out, motion is slow but continuous; zoomed in close, it's smooth.
- [ ] Click a satellite point on the globe: it becomes selected, and the list scrolls to its row.
- [ ] Turn on Track: a ground track appears starting at the satellite.
- [ ] Turn on Orbit: a closed loop at the satellite's altitude, and the satellite sits on it.
- [ ] Click a track or orbit line: does it select that satellite? (Not tested before.)
- [ ] Turn on Circle: the visibility circle follows the satellite.
- [ ] The selected satellite's track and orbit are drawn slightly wider.
- [ ] Wait two minutes with a track on: it keeps starting at the satellite (it refreshes every minute).
- [ ] Turn on Focus: the camera flies to the satellite, then follows it. You can still rotate and zoom. Turn Focus off: the camera stops following.

## 4. Right panel
- [ ] Pointing: azimuth, elevation, range and Doppler update about twice a second.
- [ ] Passes: a list of upcoming passes; Refresh works.
- [ ] Sky: curved pass paths, sharp lines (not blurry), the current position dot when above the horizon.
- [ ] Change your observer location in the Observer tab: passes update shortly after you stop typing.
- [ ] Press Escape with nothing focused: the satellite is deselected.

## 5. Saving
- [ ] Toggle something, wait a second, reload: the change is kept.
- [ ] Toggle something and reload immediately: the change is still kept.
- [ ] "Load local JSON" with the Starlink file: completes quickly and doesn't duplicate satellites.

## 6. Bulk stress (optional)
- [ ] Select all, turn Loc on for all 11k: the globe stays responsive.
- [ ] Turn Loc off again for all.
- [ ] Avoid turning on Track for all 11k at once: that is a known heavy case.
