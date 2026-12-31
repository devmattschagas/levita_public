#!/usr/bin/env python3
"""Confere uma coletânea PPTX com índice de links e a pasta importada pelo Levita.

Uso: python3 tools/conferir-coletanea.py original.pptx louvores/colecao
Apenas lê. Não imprime letras nem copia o PowerPoint para o repositório.
"""
import argparse
import hashlib
import json
import posixpath
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
REPEAT = re.compile(r"(?:BIS|[2-9][X×]|[X×][2-9])", re.I)


def normalize(text):
    return " ".join(text.split())


def xml_text(node):
    return normalize(" ".join(
        "".join(e.text or "" if e.tag.endswith("}t") else " " if e.tag.endswith("}br") else ""
                for e in p.iter())
        for p in node.findall(".//{*}p")
    ))


def box_text(box):
    return normalize(" ".join("".join(
        " " if r.get("type") == "break" else r.get("text", "")
        for r in p.get("runs", [])
    ) for p in box.get("paragraphs", [])))


def links(zip_file, part):
    base, name = posixpath.split(part)
    path = posixpath.join(base, "_rels", name + ".rels")
    try:
        relations = zip_file.read(path)
    except KeyError:
        return {}
    return {node.get("Id"): posixpath.normpath(posixpath.join(base, node.get("Target"))).lstrip("/")
            for node in ET.fromstring(relations)}


def check(pptx, collection):
    manifest = json.loads((collection / "collection.json").read_text(encoding="utf-8"))
    errors, counts = [], Counter()
    if hashlib.sha1(pptx.read_bytes()).hexdigest() != manifest["source"]["hash"]:
        errors.append("Arquivo de origem diferente do registrado na importação.")
    with ZipFile(pptx) as deck:
        pres = "ppt/presentation.xml"
        rels = links(deck, pres)
        order = [rels[n.attrib[R+"id"]] for n in ET.fromstring(deck.read(pres)).findall("./{*}sldIdLst/{*}sldId")]
        first = ET.fromstring(deck.read(order[0]))
        menu = links(deck, order[0])
        starts = {}
        for p in first.findall(".//{*}p"):
            for link in p.findall(".//{*}hlinkClick"):
                target = menu.get(link.get(R+"id"))
                if target in order:
                    starts[target] = normalize("".join(t.text or "" for t in p.findall(".//{*}t")))
        counts["links"] = len(starts)
        if len(starts) != len(manifest["songs"]):
            errors.append("O número de louvores difere do índice do PowerPoint.")
        cursor = 1
        hashes = {}
        for entry in manifest["songs"]:
            song = json.loads((collection / entry["file"]).read_text(encoding="utf-8"))
            code = entry.get("code")
            prefix = "Louvor " + str(code)
            counts["louvores"] += 1
            if cursor >= len(order) or not code or starts.get(order[cursor]) != code:
                errors.append(f"{prefix} não corresponde ao índice original na posição {cursor + 1}.")
            slides = song["compactSlides"]["slides"]
            if len(slides) != entry["slideCount"] or entry["title"] != song["title"] or code != song.get("code"):
                errors.append(f"{prefix} diverge do manifesto.")
            for number in range(1, len(slides) + 1):
                slide = slides[str(number)]
                if cursor >= len(order):
                    errors.append(f"{prefix} contém slides além do final do PowerPoint.")
                    break
                part = order[cursor]
                cursor += 1
                context = f"{prefix}, slide {cursor}"
                counts["slides"] += 1
                if slide["name"] != posixpath.basename(part) or song["source"]["slides"][number-1] != slide["name"]:
                    errors.append(f"{context} fora de ordem.")
                original = ET.fromstring(deck.read(part))
                boxes = {box["id"]: box for box in slide.get("textBoxes", {}).values()}
                assets = {obj["id"]: obj for obj in slide.get("assets", {}).values()}
                compared = set()
                title = None
                for shape in original.findall(".//{*}sp"):
                    props = shape.find("./{*}nvSpPr/{*}cNvPr")
                    if props is None or props.get("hidden") in ("1", "true"):
                        continue
                    key = props.get("id")
                    text = xml_text(shape)
                    geom = shape.find("./{*}spPr/{*}prstGeom")
                    if geom is not None and geom.get("prst") in ("rightBrace", "leftBrace"):
                        counts["chaves"] += 1
                        if assets.get(key, {}).get("shape", {}).get("name") != geom.get("prst"):
                            errors.append(f"{context} perdeu a chave {key}.")
                    if not text:
                        continue
                    box = boxes.get(key, {})
                    compared.add(key)
                    counts["textos"] += 1
                    if text != box_text(box):
                        errors.append(f"{context}, caixa {key} com texto diferente.")
                    if number == 1 and code and re.match(re.escape(code) + r"\s*[-–]", text):
                        title = normalize(re.sub("^" + re.escape(code) + r"\s*[-–]", "", text))
                    if REPEAT.fullmatch(re.sub(r"[().:\s]", "", text)):
                        counts["marcadores"] += 1
                        interval = box.get("meta", {}).get("repeatRange", {})
                        if (box.get("role") != "repeat" or interval.get("braceId") not in assets or
                                not 0 <= interval.get("start", -1) <= interval.get("end", -1)):
                            errors.append(f"{context}, repetição {key} sem intervalo ou chave.")
                if number == 1 and title != normalize(entry["title"]):
                    errors.append(f"{context}, título ou código diferente.")
                for key, box in boxes.items():
                    if key not in compared and not key.startswith("layout_") and box_text(box):
                        errors.append(f"{context} ganhou uma caixa de texto {key}.")
                blip = original.find("./{*}cSld/{*}bg//{*}blip")
                if blip is not None:
                    counts["fundos"] += 1
                    name = links(deck, part)[blip.attrib[R+"embed"]]
                    if name not in hashes:
                        hashes[name] = hashlib.sha1(deck.read(name)).digest()
                    image = slide.get("background", {}).get("image", "")
                    path = collection.parent / "_media" / Path(image).name
                    if path not in hashes:
                        hashes[path] = hashlib.sha1(path.read_bytes()).digest() if path.is_file() else None
                    if hashes[name] != hashes[path]:
                        errors.append(f"{context}, imagem de fundo diferente ou indisponível.")
        if cursor != len(order):
            errors.append(f"Faltaram {len(order)-cursor} slides.")
    return counts, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pptx", type=Path)
    parser.add_argument("collection", type=Path)
    args = parser.parse_args()
    summary, issues = check(args.pptx, args.collection)
    print(json.dumps(summary, ensure_ascii=False))
    for issue in issues:
        print(issue)
    print(f"{len(issues)} divergência(s)")
    sys.exit(int(bool(issues)))
