# /// script
# requires-python = ">=3.10"
# dependencies = ["fonttools==4.69.1", "brotli==1.2.1"]
# ///
"""
Cuts `sans/`, the letters of these screens, out of Pretendard 1.3.9:

    uv run apps/web/client/fonts/cut.py <public/variable/PretendardVariable.ttf of its release>

A browser fetches only the files whose letters it draws. The 92 of Pretendard's own web font go by Unicode, where what a
text needs lies far apart: a chat took 14 of them. Here what is used most lies together: a chat takes 5. The letters are
the same, and look the same to the pixel.

Each line of `common.txt` is a file: in the first are ㅋ, ㅠ and the like and the commonest syllables, as counted in Korean
texts of this project and in subtitles of films.
"""
import sys
from multiprocessing import Pool
from pathlib import Path
from tempfile import TemporaryDirectory

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

HERE = Path(__file__).parent
OUT = HERE / "sans"
# in Unicode's numbers, and no letter that the web font has not. Latin lies with the signs and the syllables that it lies
# with there: beside some letters of the same file the font lifts a sign, as : after 다 and - before A
LATIN = "20-22 27-2A 2C-3B 3F 41-5D 61-7B 7D A0-A1 AB AD-AE B7 BB BF 2013-2014 201C-201D 2122 AC00 ACE0 AE30 B2E4 B85C B9AC C0AC C2A4 C2DC C774 C778 C9C0 D558"
SIGNS = "23-26 2B 3C-3E 40 5E-60 7C 7E A2-A5 A7-AA AC B0-B4 B6 B8-BA BC-BE C0 C2 C6-CB CE-D0 D4 D7-D9 DB-DC DE-E0 E2 E6-EB EE-F0 F4 F7-F9 FB-FC FE-FF 394 3BC 2010 2015-2016 2018-2019 201B 201F-2022 2025-2026 2032-2033 2039-203B 20A9 20AC 2190-2199 21B3 21D2 21E7 2248-2265 22EF 2460-2469 25A0-25A1 25B2-25B7 25BC-25C1 25C6-25CF 2605-2606 3000-3002 3008-3011"
KANA = "3041-3093 30A1-30F6 30FB-30FC FF01-FF5E FFE0-FFE6"
OTHER = "111 126-127 131-133 138 13F-142 14A-14B 152-153 166-167 2BC 2C7 2D0 2D8-2DD 391-393 395-3A9 3B1-3BB 3BD-3C1 3C3-3C9 2030 2034-2036 203C 203E 2042 2074 207A-207F 2081-2084 2103 2109-2116 2121 2126 212B 2153 215B-215E 2160-2169 2170-2179 21B0-21B1 21B4 21D0 21D4 2202 2206-2211 221A-222B 226A-226B 246A-24CF 24EB-24F4 25E6-25EF 2661-266A 2756-277F 3003 3014-3019 301C 301E-301F 3164-318E 321C-33DD"
KOREAN, RARE_FILES = "3131-318E AC00-D7A3", 20


def letters(ranges):
    ends = [part.split("-") for part in ranges.split()]
    return {letter for each in ends for letter in range(int(each[0], 16), int(each[-1], 16) + 1)}


def ranges(letters):
    first = sorted(letter for letter in letters if letter - 1 not in letters)
    last = sorted(letter for letter in letters if letter + 1 not in letters)
    return ", ".join(f"U+{a:X}" if a == b else f"U+{a:X}-{b:X}" for a, b in zip(first, last))


def cut(whole, name, letters):
    # the signs lie with others here than in the web font, so none of them minds the one beside it
    features = ["tnum"] if name == "signs" else ["calt", "clig", "kern", "tnum"]
    options = subset.Options(flavor="woff2", notdef_outline=True, layout_features=features, name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14])
    font, cutter = TTFont(whole, recalcTimestamp=False), subset.Subsetter(options)
    cutter.populate(unicodes=letters)
    cutter.subset(font)
    subset.save_font(font, OUT / f"{name}.woff2", options)


def face(name, held):
    return f'@font-face {{ font-family: "Ovis Sans"; src: url("./{name}.woff2") format("woff2"); font-weight: 400 700; font-display: swap; unicode-range: {ranges(held)}; }}\n'


def main(source):
    # nothing here is as bold as 930, but with less of the axis every letter above 400 would move by a hundredth of a pixel
    font = instantiateVariableFont(TTFont(source, recalcTimestamp=False), {"wght": (400, 930)})
    # its licence (SIL OFL 1.1) keeps the name for the font as it came
    for name in font["name"].names:
        if name.nameID in (1, 3, 4, 6):
            name.string = "OvisSans" if name.nameID == 6 else "Ovis Sans"
    font["fvar"].instances = []

    has, common = set(font.getBestCmap()), [{ord(letter) for letter in line} for line in (HERE / "common.txt").read_text("utf-8").split()]
    latin, signs, kana, other = (letters(held) & has for held in (LATIN, SIGNS, KANA, OTHER))
    rare = sorted((letters(KOREAN) & has) - latin - other - set().union(*common))
    step = -(-len(rare) // RARE_FILES)
    # Latin last: by the last one Safari chooses what draws a letter that none of them has, as ⌘ or ✓
    files = {f"rare-{i + 1}": set(rare[i * step:(i + 1) * step]) for i in range(RARE_FILES)} | {"other": other, "kana": kana}
    files |= {f"hangul-{i + 1}": line - latin for i, line in enumerate(common)} | {"signs": signs, "latin": latin}

    OUT.mkdir(exist_ok=True)
    for old in OUT.iterdir():
        old.unlink()
    with TemporaryDirectory() as folder, Pool() as pool:
        whole = f"{folder}/whole.ttf"
        font.save(whole)
        pool.starmap(cut, [(whole, name, held) for name, held in files.items()])
    # each says just what it has, though that is long: a terminal that draws on a canvas fetches every file that names a letter
    (OUT / "font.css").write_text("/* Made by ../cut.py */\n" + "".join(face(name, held) for name, held in files.items()))


if __name__ == "__main__":
    main(sys.argv[1])
