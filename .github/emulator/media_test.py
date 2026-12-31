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

    print('ACTIONS', re.findall(r'actions=(\d+)', sh('dumpsys media_session')))
    # Pause first: the moving seek bar stops uiautomator from reading the panel
    key('pause')
    nxt = None
    sh('cmd statusbar expand-settings'); time.sleep(5)
    for _ in range(4):
        ui = nodes()
        print('SHADE', [t for t, _, _ in ui if len(t) > 2][:40])
        nxt = next((n for n in ui if re.fullmatch(r'next( track| song)?', n[0], re.I)), None)
        if nxt:
            break
        time.sleep(4)
    check('notification has Next button', bool(nxt), nxt)
    if nxt:
        before = state(); tap(nxt[1], nxt[2]); time.sleep(10); after = state()
        check('notification Next changes song', after[1] != before[1], f'{before} -> {after}')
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

crash = adb('logcat', '-d', '-b', 'crash')
check('no app crash', PKG not in crash, crash[-1500:])
print('SUMMARY', sum(ok for _, ok in results), 'of', len(results), 'passed')
