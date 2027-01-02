import re, subprocess, time
import xml.etree.ElementTree as ET

PKG = 'com.vibestream.app'

def adb(*args):
    try:
        return subprocess.run(['adb', *args], capture_output=True, text=True, errors='replace', timeout=90).stdout
    except subprocess.TimeoutExpired:
        return ''

def sh(cmd):
    return adb('shell', cmd)

def nodes():
    sh('rm -f /sdcard/ui.xml')
    sh('uiautomator dump /sdcard/ui.xml')
    raw = sh('cat /sdcard/ui.xml')
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return []
    out = []
    for n in root.iter('node'):
        label = n.get('text') or n.get('content-desc')
        box = list(map(int, re.findall(r'\d+', n.get('bounds', ''))))
        if label and len(box) == 4:
            out.append((label, (box[0] + box[2]) // 2, (box[1] + box[3]) // 2))
    return out

def tap(x, y):
    sh(f'input tap {x} {y}')

def state():
    dump = sh('dumpsys media_session')
    for block in re.split(r'\n(?=\s{4}\S)', dump):
        if f'package={PKG}' in block and 'PlaybackState' in block:
            st = re.search(r'state=(?:[A-Z_]+\()?(\d+)', block)
            title = re.search(r'description=([^\n]*)', block)
            return (st.group(1) if st else None, title.group(1).strip() if title else None)
    return (None, None)


def all_nodes():
    sh('rm -f /sdcard/ui.xml'); sh('uiautomator dump /sdcard/ui.xml')
    try:
        root = ET.fromstring(sh('cat /sdcard/ui.xml'))
    except ET.ParseError:
        return []
    out = []
    for n in root.iter('node'):
        box = list(map(int, re.findall(r'\d+', n.get('bounds', ''))))
        if len(box) == 4:
            out.append((n.get('class', ''), n.get('text') or n.get('content-desc') or '', box))
    return out

def position():
    dump = sh('dumpsys media_session')
    for block in re.split(r'\n(?=\s{4}\S)', dump):
        if f'package={PKG}' in block and 'PlaybackState' in block:
            m = re.search(r'position=(\d+)', block)
            return int(m.group(1)) if m else -1
    return -1

def playback(tag):
    dump = sh('dumpsys media_session')
    for block in re.split(r'\n(?=\s{4}\S)', dump):
        if f'package={PKG}' in block and 'PlaybackState' in block:
            print('STATE', tag, re.search(r'PlaybackState[^\n]*', block).group(0)[:200], flush=True)
            return

def settled_position(tag):
    # Play briefly so the session publishes a fresh position, then pause again.
    playback(tag + ' paused')
    sh('cmd media_session dispatch play'); time.sleep(3)
    sh('cmd media_session dispatch pause'); time.sleep(3)
    playback(tag + ' after-resume')
    return position()

def screenshot(tag):
    import base64, io
    from PIL import Image
    raw = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=90).stdout
    img = Image.open(io.BytesIO(raw)).convert('RGB')
    img.thumbnail((540, 1200))
    buf = io.BytesIO(); img.save(buf, 'JPEG', quality=60)
    data = base64.b64encode(buf.getvalue()).decode()
    for i in range(0, len(data), 4000):
        print(f'SHOT {tag} {data[i:i + 4000]}')

def find_label(rx):
    return next((n for n in nodes() if re.search(rx, n[0], re.I)), None)

def ask(command, expect, wait=20):
    box = find_label(r'^ask vibe assistant$|ask me to play')
    if not box:
        check(f'assistant: {command}', False, 'no input box')
        return ''
    tap(box[1], box[2]); time.sleep(2)
    sh('input text ' + command.replace(' ', '%s'))
    time.sleep(2)
    sh('input keyevent KEYCODE_ENTER')
    time.sleep(wait)
    if state()[0] == '3':
        key('pause')
    sh('input keyevent KEYCODE_ESCAPE'); time.sleep(3)
    texts = [t for t, _, _ in nodes() if len(t) > 2]
    hit = next((t for t in texts if re.search(expect, t, re.I)), None)
    check(f'assistant: {command}', bool(hit), hit or texts[-14:])
    return hit or ''

results = []
def check(name, ok, detail):
    results.append((name, ok))
    print(f'RESULT {"PASS" if ok else "FAIL"} | {name} | {detail}', flush=True)

def key(name):
    sh(f'cmd media_session dispatch {name}')
    time.sleep(8)

print(adb('install', '-r', '-g', 'VibeStream.apk'))
def launch():
    sh(f'monkey -p {PKG} -c android.intent.category.LAUNCHER 1')

sh('settings put global hide_error_dialogs 1')
time.sleep(60)
sh('am force-stop com.google.android.apps.nexuslauncher')
time.sleep(15)
launch()
time.sleep(45)

started = False
for attempt in range(30):
    ui = nodes()
    print('UI', [t for t, _, _ in ui if len(t) > 2 and ord(t[0]) < 0xF000][:30], flush=True)
    find = lambda rx: next((n for n in ui if re.search(rx, n[0], re.I)), None)
    anr = find(r"isn't responding")
    if anr:
        wait = find(r'^wait$')
        if wait:
            tap(wait[1], wait[2])
        time.sleep(10)
        launch()
        time.sleep(10)
        continue
    guest = find(r'^explore as guest$')
    if guest:
        tap(guest[1], guest[2])
        time.sleep(30)
        continue
    skip = find(r'^(skip|skip for now|maybe later|not now)$') or find(r'\bskip\b')
    play = find(r'play mix')
    if find(r'CUSTOMIZE YOUR TASTE'):
        sh('input keyevent KEYCODE_BACK')
        time.sleep(5)
        continue
    if skip:
        tap(skip[1], skip[2])
    elif play:
        tap(play[1], play[2])
        time.sleep(25)
        if state()[0] == '3':
            started = True
            break
    else:
        sh('input swipe 500 1700 500 800 400')
    time.sleep(6)

check('song starts playing', started, state())
if started:
    before = state(); key('next'); after = state()
    check('headset NEXT changes song', after[1] != before[1] and after[0] == '3', f'{before} -> {after}')
    before = state(); key('next'); after = state()
    check('second NEXT changes song', after[1] != before[1] and after[0] == '3', f'{before} -> {after}')
    before = state(); key('next'); after = state()
    check('third NEXT changes song', after[1] != before[1] and after[0] == '3', f'{before} -> {after}')
    before = state(); sh('cmd media_session dispatch previous'); time.sleep(1); key('previous'); after = state()
    check('PREVIOUS twice goes to earlier song', after[1] != before[1] and after[0] == '3', f'{before} -> {after}')
    key('pause'); s = state(); check('headset PAUSE', s[0] == '2', s)
    key('play'); s = state(); check('headset PLAY', s[0] == '3', s)

    acts = [int(a) for a in re.findall(r'actions=(\d+)', sh('dumpsys media_session'))]
    print('ACTIONS', acts)
    check('session offers previous, next and seek', any(a & 16 and a & 32 and a & 256 for a in acts), acts)
    # Pause first: the moving seek bar stops uiautomator from reading the panel
    key('pause')
    sh('cmd statusbar expand-settings'); time.sleep(6)
    ui = []
    for _ in range(4):
        ui = nodes()
        if any(re.fullmatch(r'next( track| song)?', n[0], re.I) for n in ui):
            break
        time.sleep(4)
    print('SHADE', [t for t, _, _ in ui if len(t) > 2][:40])
    screenshot('shade')
    pick = lambda rx: next((n for n in ui if re.fullmatch(rx, n[0], re.I)), None)
    prev, play, nxt = pick(r'previous( track| song)?'), pick(r'play|pause'), pick(r'next( track| song)?')
    check('notification has previous at left, next at right, play/pause between or above',
          bool(prev and play and nxt and prev[1] < play[1] < nxt[1] and abs(prev[2] - nxt[2]) < 40), (prev, play, nxt))
    if nxt:
        before = state(); tap(nxt[1], nxt[2]); time.sleep(10); after = state()
        check('notification Next changes song', after[1] != before[1], f'{before} -> {after}')
    if state()[0] == '3':
        key('pause')
    bars = [b for c, _, b in all_nodes() if c.endswith('SeekBar') and play and abs((b[1] + b[3]) // 2 - play[2]) < 260 and b[2] - b[0] > 200]
    print('SEEKBARS', bars)
    if bars:
        b = min(bars, key=lambda b: abs((b[1] + b[3]) // 2 - play[2])); y = (b[1] + b[3]) // 2; width = b[2] - b[0]
        # The system only accepts a drag that starts on the thumb, so try a few spots.
        before = settled_position('drag-before'); after = before
        # Reopen the shade before each try so a swiped card is back in place.
        for start, millis in ((214, 1500), (228, 1500), (243, 1500), (258, 1500), (228, 600), (243, 600)):
            sh('cmd statusbar collapse'); time.sleep(2)
            sh('cmd statusbar expand-settings'); time.sleep(5)
            sh(f'input touchscreen swipe {start} {y} {start + 450} {y} {millis}'); time.sleep(6)
            after = position(); playback(f'drag from x={start} {millis}ms')
            if after - before > 20000:
                break
        screenshot('dragged')
        check('notification timeline can be dragged', after - before > 20000, f'{before} -> {after}')
    else:
        check('notification timeline can be dragged', False, 'no seek bar found')
    sh('cmd statusbar collapse'); time.sleep(3)
    if state()[0] != '3':
        key('play')

    sh('input keyevent KEYCODE_HOME'); sh('input keyevent KEYCODE_SLEEP'); time.sleep(8)
    before = state(); key('next'); after = state()
    check('NEXT with screen off', after[1] != before[1] and after[0] == '3', f'{before} -> {after}')

    if state()[0] != '3':
        key('play')
    adb('emu', 'gsm', 'call', '5551234'); time.sleep(10); s = state()
    check('pauses for incoming call', s[0] == '2', s)
    adb('emu', 'gsm', 'cancel', '5551234'); time.sleep(15); s = state()
    check('resumes after call', s[0] == '3', s)
    launch(); time.sleep(10)
    if state()[0] == '3':
        key('pause')
    tab = find_label(r'^(,? ?)?assistant(, tab.*)?$|assistant')
    check('assistant tab found', bool(tab), tab)
    if tab:
        tap(tab[1], tab[2]); time.sleep(12)
        screenshot('assistant')
        ask('volume 40', r'volume set to 40')
        ask('shuffle on and volume 100', r'volume set to 100')
        before = settled_position('cmd-before'); ask('skip forward 30 seconds', r'moved to')
        after = position(); playback('cmd-after, still paused')
        check('seek command moves the song and the timeline updates while paused', after - before > 20000, f'{before} -> {after}')
        old = state()[1]; ask('play anirudh songs', r'^starting', 30)
        check('play command changes song', state()[1] != old, f'{old} -> {state()[1]}')
        ask('create a tamil love songs playlist and play it', r'playlists need sign-in|created', 30)
        ask('download 2 tamil songs', r'download finished: [1-9]', 60)
        ask('download all songs', r'download(ing| finished| of)|starting the download', 30)
        mic = find_label(r'^tap to talk$')
        check('tap to talk button present', bool(mic), mic)
        if mic:
            tap(mic[1], mic[2]); time.sleep(8)
        screenshot('assistant-end')

crash = adb('logcat', '-d', '-b', 'crash')
check('no app crash', PKG not in crash, crash[-1500:])
print('SUMMARY', sum(ok for _, ok in results), 'of', len(results), 'passed')
