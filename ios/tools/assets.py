#!/usr/bin/env python3
"""Copies the APK's web pages into OUT, with the one line that has to know the app's own scheme.  Usage: assets.py OUT"""
import pathlib, shutil, sys

source = pathlib.Path(__file__).resolve().parents[2] / "app/src/main/assets"
out = pathlib.Path(sys.argv[1])
shutil.rmtree(out, ignore_errors=True)
shutil.copytree(source, out)
page = out / "studio/shared.js"
text, old = page.read_text(), "t.protocol!==`https:`&&t.protocol!==`http:`"
if text.count(old) != 1:
    sys.exit("error: studio/shared.js no longer checks an address the way this script knows")
page.write_text(text.replace(old, "t.protocol!==`rosebutton:`"))
