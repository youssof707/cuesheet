// Pumpyoursound download gate (pumpyoursound.com/f/<user>/<slug>/<id>).
//
// How the page works (verified 2026-12-02 on pumpyoursound.com/f/madmize/warface-mashup-6-0-madmize-kickedit/145566):
// - Cookiebot banner: "Deny" button.
// - form#frm-freeDownloadForm with steps in ul#steps; each has .fangateStep.state that gets class "done".
//   - SoundCloud follow: div.socBtn__soundcloud (data-href /auth/soundcloud-events/…) opens a popup to
//     secure.soundcloud.com/authorize (pumpyoursound client), button #submit_approval "Allow". PYS then
//     follows the artist AND its own accounts (pumpyoursound, bigedmsounds, …) over OAuth.
//   - Comment: input.fangatex__icomment, a#fangate-send-comment. TRAP: the link's data-href carries the
//     text and is only rebuilt on input/keyup events; CDP insertText doesn't fire them, so the site's
//     random preset ("Nice Cover!!! …") would be posted. Set the value and dispatch input/keyup, then
//     check data-href has our text before clicking. Clicking opens the same OAuth popup again.
// - Finally input[type=submit][name=send] "Download" posts the form; Chrome downloads the file.
// - PYS posts the comment itself, so the core skips its own (postsComment).

import { COMMENT_PHRASES } from '../config.mjs';

export default {
  name: 'pumpyoursound',
  postsComment: true,
  match: url => /(^|\.)pumpyoursound\.com$/i.test(new URL(url).hostname) && /^\/f\//.test(new URL(url).pathname),

  async run({ browser, page, url, step, fail, CODES, sleep, browserDownload }) {
    step('pumpyoursound: open gate');
    await page.goto(url);
    await page.waitFor(() => !!document.querySelector('#frm-freeDownloadForm'), { label: 'form#frm-freeDownloadForm' });
    await page.eval(() => { const b = [...document.querySelectorAll('button,a')].find(e => /^Deny$/.test(e.innerText.trim()) && e.offsetParent); b && b.click(); return true; });
    await sleep(800);

    const steps = () => page.eval(() => [...document.querySelectorAll('#steps .fangateStep')].map(e => ({ kind: (e.className.match(/fangateStep--(\w+)/) || [])[1], done: e.classList.contains('done') })));
    const approve = async (kind) => {
      const end = Date.now() + 60000;
      let allowed = 0;
      while (Date.now() < end) {
        if ((await steps()).find(s => s.kind === kind)?.done) { await browser.closePopups(); return; }
        for (const t of await browser.pageTargets()) {
          if (!t.url.includes('secure.soundcloud.com/authorize')) continue;
          const p = await browser.attach(t.targetId);
          if (await p.eval(() => !!document.querySelector('#submit_approval')).catch(() => false)) { await p.click('#submit_approval'); allowed++; }
        }
        await sleep(1000);
      }
      fail(CODES.GATE_CHANGED, `pumpyoursound ${kind} step not marked done 60s after connecting (OAuth popup not found/handled)`, { steps: await steps(), allowed });
    };

    const known = ['soundcloud', 'comment'];
    const unknown = (await steps()).filter(s => !known.includes(s.kind));
    if (unknown.length) fail(CODES.GATE_CHANGED, `unknown pumpyoursound steps: ${unknown.map(s => s.kind).join(', ')}; add handlers`, { steps: await steps() });

    if (!(await steps()).find(s => s.kind === 'soundcloud')?.done) {
      step('pumpyoursound: SoundCloud follow (OAuth)');
      await page.click('.socBtn__soundcloud');
      await approve('soundcloud');
    }
    if ((await steps()).some(s => s.kind === 'comment' && !s.done)) {
      step('pumpyoursound: comment (OAuth)');
      const text = COMMENT_PHRASES[Math.floor(Math.random() * COMMENT_PHRASES.length)];
      const href = await page.eval(t => {
        const i = document.querySelector('input.fangatex__icomment');
        i.value = t;
        for (const ev of ['input', 'change', 'keyup', 'blur']) i.dispatchEvent(new Event(ev, { bubbles: true }));
        return document.querySelector('#fangate-send-comment')?.getAttribute('data-href') || '';
      }, text);
      if (new URLSearchParams(href.split('?')[1] || '').get('text') !== text)
        fail(CODES.GATE_CHANGED, 'pumpyoursound comment link did not pick up our text (would post the site\'s preset comment)', { href, text });
      await page.click('#fangate-send-comment');
      await approve('comment');
    }

    step('pumpyoursound: download');
    const { file } = await browserDownload(() => page.click('#frm-freeDownloadForm input[type=submit][name=send]'));
    return { file };
  },
};
