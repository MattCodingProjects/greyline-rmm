# -*- mode: python ; coding: utf-8 -*-
import os
import sys

# The pywin32 service modules are imported lazily and inside `if sys.platform ==
# "win32"` guards (windows_service.py / agent.py), so PyInstaller's static
# analysis can miss them. win32timezone in particular is imported lazily by
# pywin32 at runtime and is a well-known frozen-service gotcha — without it the
# service start fails with ModuleNotFoundError. These are Windows-only so the
# macOS build (which can't resolve them) is left untouched.
hiddenimports = ['scan_engine']
if sys.platform == 'win32':
    hiddenimports += [
        'win32timezone',
        'servicemanager',
        'win32serviceutil',
        'win32service',
        'win32event',
    ]

# scan_engine (vendored agent-hosted scanning) shells out to the real nmap
# binary via python-nmap; PyInstaller only bundles Python code, so the nmap
# program directory must be added explicitly or the frozen agent can't find
# nmap.exe at runtime. Build hosts with nmap somewhere else set
# GREYLINE_NMAP_DIR; otherwise the default Nmap installer location is used.
# Fail-soft either way: a missing directory just builds without the bundle
# (the agent's lazy nmap guard keeps a scanless agent fully functional), but
# an explicitly configured path that doesn't exist is a build-host mistake
# worth failing loudly on.
#
# GREYLINE_NMAP_DIR=none (or 'off') is an explicit OPT-OUT: build a scanless
# agent even on a build host that has nmap installed. Bundling nmap roughly
# doubles the exe (~20MB -> ~40MB) and puts a port scanner on every endpoint
# the agent is installed on, which is a common AV/EDR quarantine trigger — and
# quarantining the bundle kills the agent on that machine. Since agent-hosted
# scanning is disabled per company until explicitly scoped, the scanner is
# dormant weight until you actually need it. Opt back in by unsetting the var
# (or pointing it at the Nmap directory) when scanning is scoped for a client.
binaries = []
if sys.platform == 'win32':
    _nmap_env = os.environ.get('GREYLINE_NMAP_DIR')
    _opted_out = _nmap_env is not None and _nmap_env.strip().lower() in ('none', 'off', '')
    if _opted_out:
        print('GreylineAgent.spec: GREYLINE_NMAP_DIR=%r — building WITHOUT the nmap bundle '
              '(agent-hosted scanning will be unavailable on this build)' % _nmap_env)
    else:
        _nmap_dir = _nmap_env or r'C:\Program Files (x86)\Nmap'
        if os.path.isdir(_nmap_dir):
            binaries.append((os.path.join(_nmap_dir, '*'), 'Nmap'))
        elif _nmap_env:
            raise SystemExit(f'GREYLINE_NMAP_DIR is set but not a directory: {_nmap_dir}')

a = Analysis(
    ['agent.py'],
    pathex=[],
    binaries=binaries,
    datas=[],
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

if sys.platform == 'darwin':
    # macOS — build a .app bundle
    exe = EXE(
        pyz,
        a.scripts,
        a.binaries,
        a.datas,
        [],
        name='GreylineAgent',
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=False,
        runtime_tmpdir=None,
        console=False,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
    )
    app = BUNDLE(
        exe,
        name='GreylineAgent.app',
        icon=None,
        bundle_identifier='com.greyline.agent',
        info_plist={
            'LSBackgroundOnly': True,
        },
    )
else:
    # Windows — build a single .exe
    exe = EXE(
        pyz,
        a.scripts,
        a.binaries,
        a.datas,
        [],
        name='GreylineAgent',
        debug=False,
        bootloader_ignore_signals=False,
        strip=False,
        upx=True,
        upx_exclude=[],
        runtime_tmpdir=None,
        console=True,
        disable_windowed_traceback=False,
        argv_emulation=False,
        target_arch=None,
        codesign_identity=None,
        entitlements_file=None,
    )
