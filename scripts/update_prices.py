#!/usr/bin/env python3
"""Cập nhật giá TCGPlayer (thẻ EN) từ tcgcsv.com vào prices/*.json.

Chạy hằng ngày bằng GitHub Actions (.github/workflows/update-prices.yml).
tcgcsv cập nhật khoảng 20:00 UTC mỗi ngày.

Định dạng file (giữ nguyên như app đang đọc):
  prices/<MÃ BỘ>.json = {"DUNE-EN001": [{"r": rarity, "id": productId,
                          "m": marketPrice, "l": lowPrice, "s": "1st"|"Unl"|"Ltd"}], ...}
  - Một file cho mỗi bộ (abbreviation của group trên TCGPlayer, "/" đổi thành "-").
  - Thêm một file cho mỗi tiền tố mã thẻ (phần trước dấu "-") nếu khác tên bộ,
    vì app tìm file theo tiền tố mã (vd TKN5-EN001 -> prices/TKN5.json).
  - prices/_index.json = {abbreviation: groupId}

An toàn: không bao giờ xóa file; nếu tải lỗi quá nhiều bộ thì dừng, không ghi gì.
Chỉ dùng thư viện chuẩn của Python.

Dùng:  python3 scripts/update_prices.py [--out prices] [--dry-run]
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://tcgcsv.com/tcgplayer/2"  # categoryId 2 = YuGiOh
UA = "ygo-price-sync/1.0 (+GitHub Actions)"
SUB = {"1st Edition": "1st", "Unlimited": "Unl", "Limited": "Ltd"}
SUB_ORDER = {"1st": 0, "Unl": 1, "Ltd": 2}
MAX_FAIL_RATIO = 0.05


def get_json(url, tries=4):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.loads(r.read().decode("utf-8"))
            if isinstance(data, dict) and data.get("success") is False:
                raise RuntimeError("tcgcsv errors: %s" % data.get("errors"))
            return data.get("results", []) if isinstance(data, dict) else data
        except (urllib.error.URLError, OSError, ValueError, RuntimeError) as e:
            last = e
            time.sleep(2 * (i + 1))
    raise RuntimeError("%s: %s" % (url, last))


def ext(product, name):
    for e in product.get("extendedData") or []:
        if e.get("name") == name:
            return (e.get("value") or "").strip()
    return ""


def money(v):
    return None if v is None else round(float(v), 2)


def fetch_group(g):
    gid = g["groupId"]
    products = get_json("%s/%s/products" % (BASE, gid))
    time.sleep(0.2)
    prices = get_json("%s/%s/prices" % (BASE, gid))
    by_pid = {}
    for p in prices:
        by_pid.setdefault(p.get("productId"), []).append(p)
    cards = {}  # number -> [entry]
    for prod in sorted(products, key=lambda x: x.get("productId") or 0):
        number = ext(prod, "Number").upper()
        if not number or "-" not in number:
            continue  # hộp, gói... không phải lá thẻ
        rarity = ext(prod, "Rarity")
        pid = prod.get("productId")
        rows = by_pid.get(pid) or [{}]
        rows = sorted(rows, key=lambda r: SUB_ORDER.get(SUB.get(r.get("subTypeName"), ""), 9))
        for r in rows:
            e = {"r": rarity, "id": pid}
            m, l = money(r.get("marketPrice")), money(r.get("lowPrice"))
            if m is not None:
                e["m"] = m
            if l is not None:
                e["l"] = l
            s = SUB.get(r.get("subTypeName"))
            if s:
                e["s"] = s
            cards.setdefault(number, []).append(e)
    return cards


def safe_name(s):
    return s.strip().upper().replace("/", "-").replace("\\", "-").replace(" ", "")


def merge(dst, cards):
    for num, entries in cards.items():
        cur = dst.setdefault(num, [])
        seen = {(x.get("id"), x.get("s")) for x in cur}
        for e in entries:
            k = (e.get("id"), e.get("s"))
            if k not in seen:
                cur.append(e)
                seen.add(k)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="prices")
    ap.add_argument("--dry-run", action="store_true", help="tải và kiểm tra, không ghi file")
    ap.add_argument("--workers", type=int, default=4)
    args = ap.parse_args()

    groups = get_json(BASE + "/groups")
    if len(groups) < 100:
        sys.exit("Danh sách bộ quá ngắn (%d) — dừng để an toàn." % len(groups))

    files, index, failed = {}, {}, []

    def work(g):
        try:
            return g, fetch_group(g), None
        except Exception as e:  # noqa: BLE001
            return g, None, e

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for g, cards, err in pool.map(work, groups):
            if err is not None:
                failed.append((g.get("abbreviation"), str(err)))
                continue
            if not cards:
                continue
            abbr = safe_name(g.get("abbreviation") or "")
            if abbr:
                index[abbr] = g["groupId"]
                merge(files.setdefault(abbr, {}), cards)
            by_prefix = {}
            for num, entries in cards.items():
                pref = safe_name(num.split("-")[0])
                if pref and pref != abbr:
                    by_prefix.setdefault(pref, {})[num] = entries
            for pref, sub in by_prefix.items():
                merge(files.setdefault(pref, {}), sub)

    print("Bộ: %d, tải lỗi: %d, file giá: %d" % (len(groups), len(failed), len(files)))
    for a, e in failed[:20]:
        print("  lỗi %s: %s" % (a, e))
    if len(failed) > MAX_FAIL_RATIO * len(groups):
        sys.exit("Quá nhiều bộ tải lỗi — không ghi gì.")
    if len(files) < 300:
        sys.exit("Quá ít file giá (%d) — không ghi gì." % len(files))

    changed = 0
    if not args.dry_run:
        os.makedirs(args.out, exist_ok=True)
        out = dict(files)
        out["_index"] = index
        for name, data in out.items():
            path = os.path.join(args.out, name + ".json")
            text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
            old = None
            if os.path.exists(path):
                with open(path, encoding="utf-8") as f:
                    old = f.read()
            if old != text:
                with open(path, "w", encoding="utf-8") as f:
                    f.write(text)
                changed += 1
    print("File thay đổi: %d%s" % (changed, " (chạy thử, không ghi)" if args.dry_run else ""))


if __name__ == "__main__":
    main()
