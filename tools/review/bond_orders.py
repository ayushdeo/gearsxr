"""ReaxFF bond orders for the atom pairs of a machine review (roadmap 1.3 and 1.7).

Reads a LAMMPS dump again with LAMMPS (`rerun`), computes the ReaxFF bond order of every
atom pair in each frame (`fix reaxff/bonds`), and keeps the pairs listed in pairs.json
(written by `machine_review.ts prepare`). The force field's bond order is its own measure of
bonding, separate from the distance cutoffs the detector uses.

Usage (needs: pip install lammps; an MPI runtime, e.g. apt install libmpich12):
    python tools/review/bond_orders.py <run.dump[.gz]> <review dir>
        [--ffield PATH] [--threads N] [--work DIR]

Writes <review dir>/bond-orders.json. Needs about 0.5 GB of free disk for the temporary bond
file of a 10,001-frame, 352-atom run, which is deleted afterwards. Takes about 6 minutes on
4 threads for that run.
"""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import sys
import tempfile
import time

import numpy as np
from lammps import lammps

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "thermal"))
from run_tobermorite import FFIELD_URL, MASSES, ROOT  # noqa: E402

DEFAULT_FFIELD = os.path.join(ROOT, "tools", "thermal", "work", "ffield-CaSiOH.reax")


def read_first_frame(path):
    """Timesteps of the first two frames, the box lines, and (id, element, x, y, z) rows."""
    with open(path) as f:
        assert f.readline().startswith("ITEM: TIMESTEP"), "not a LAMMPS dump"
        step0 = int(f.readline())
        f.readline()
        n = int(f.readline())
        box_header = f.readline()
        box = [[float(v) for v in f.readline().split()] for _ in range(3)]
        columns = f.readline().split()[2:]
        rows = [f.readline().split() for _ in range(n)]
        step1 = None
        for line in f:
            if line.startswith("ITEM: TIMESTEP"):
                step1 = int(next(f))
                break
    need = {"id", "element", "x", "y", "z"}
    if not need <= set(columns):
        raise SystemExit(f"the dump needs columns {sorted(need)}; it has {columns}")
    col = {c: i for i, c in enumerate(columns)}
    atoms = [(int(r[col["id"]]), r[col["element"]], *(float(r[col[c]]) for c in "xyz")) for r in rows]
    return step0, step1, box_header, box, atoms


def write_data(path, box_header, box, atoms, elements):
    """A LAMMPS data file from the first frame, so memory is sized for the dump's density."""
    triclinic = "xy xz yz" in box_header
    if triclinic:
        (xlo_b, xhi_b, xy), (ylo_b, yhi_b, xz), (zlo, zhi, yz) = box
        xlo = xlo_b - min(0.0, xy, xz, xy + xz)
        xhi = xhi_b - max(0.0, xy, xz, xy + xz)
        ylo = ylo_b - min(0.0, yz)
        yhi = yhi_b - max(0.0, yz)
    else:
        (xlo, xhi), (ylo, yhi), (zlo, zhi) = [b[:2] for b in box]
        xy = xz = yz = 0.0
    with open(path, "w") as f:
        f.write(f"first frame of the dump ({len(atoms)} atoms)\n\n{len(atoms)} atoms\n{len(elements)} atom types\n\n")
        f.write(f"{xlo} {xhi} xlo xhi\n{ylo} {yhi} ylo yhi\n{zlo} {zhi} zlo zhi\n")
        if triclinic:
            f.write(f"{xy} {xz} {yz} xy xz yz\n")
        f.write("\nMasses\n\n")
        for t, el in enumerate(elements, 1):
            f.write(f"{t} {MASSES[el]}\n")
        f.write("\nAtoms # charge\n\n")
        for i, el, x, y, z in atoms:
            f.write(f"{i} {elements.index(el) + 1} 0.0 {x} {y} {z}\n")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("dump")
    p.add_argument("review_dir")
    p.add_argument("--ffield", default=DEFAULT_FFIELD, help="ReaxFF parameter file (downloaded if missing)")
    p.add_argument("--threads", type=int, default=os.cpu_count() or 1)
    p.add_argument("--work", help="folder for temporary files (default: a new temporary folder)")
    args = p.parse_args()

    with open(os.path.join(args.review_dir, "pairs.json")) as f:
        request = json.load(f)
    work = args.work or tempfile.mkdtemp(prefix="bond-orders-")
    os.makedirs(work, exist_ok=True)

    # The dump, uncompressed, and its SHA-256 (of the uncompressed bytes, as the review set records).
    sha = hashlib.sha256()
    if args.dump.endswith(".gz"):
        dump = os.path.join(work, "run.dump")
        with gzip.open(args.dump, "rb") as src, open(dump, "wb") as dst:
            while chunk := src.read(1 << 20):
                sha.update(chunk)
                dst.write(chunk)
    else:
        dump = args.dump
        with open(dump, "rb") as f:
            while chunk := f.read(1 << 20):
                sha.update(chunk)
    sha = sha.hexdigest()
    if request.get("sha256") and request["sha256"] != sha:
        raise SystemExit(f"{args.dump} is not the trajectory the review was prepared from (SHA-256 differs)")

    if not os.path.exists(args.ffield):
        os.makedirs(os.path.dirname(args.ffield), exist_ok=True)
        import urllib.request
        urllib.request.urlretrieve(FFIELD_URL, args.ffield)

    step0, step1, box_header, box, atoms = read_first_frame(dump)
    every = (step1 - step0) if step1 is not None else 1
    elements = sorted({a[1] for a in atoms}, key=lambda e: ["Ca", "Si", "O", "H"].index(e) if e in MASSES else 99)
    unknown = [e for e in elements if e not in MASSES]
    if unknown:
        raise SystemExit(f"no mass for {unknown}; this script knows {sorted(MASSES)}")
    index_of_id = {a[0]: i for i, a in enumerate(atoms)}  # Chapters numbers atoms in dump order from 0

    data = os.path.join(work, "first-frame.data")
    write_data(data, box_header, box, atoms, elements)
    control = os.path.join(work, "control.reax")
    with open(control, "w") as f:
        f.write("bond_graph_cutoff 0.001\n")  # list every pair ReaxFF gives a bond order (default lists only >= 0.3)
    bonds = os.path.join(work, "bonds.txt")

    os.environ["OMP_NUM_THREADS"] = str(args.threads)
    lmp = lammps(cmdargs=["-nocite", "-log", os.path.join(work, "log.lammps"), "-screen", "none",
                          "-sf", "omp", "-pk", "omp", str(args.threads)])
    script = f"""
units real
atom_style charge
boundary p p p
box tilt large
read_data {data}
pair_style reaxff {control} checkqeq yes safezone 3.0 mincap 150
pair_coeff * * {args.ffield} {' '.join(elements)}
fix qeq all qeq/reaxff 1 0.0 10.0 1.0e-6 reaxff maxiter 400
neighbor 0.5 bin
neigh_modify every 1 delay 0 check yes
fix bo all reaxff/bonds {every} {bonds}
thermo {every * 100}
rerun {dump} dump x y z box yes
"""
    started = time.time()
    for line in script.strip().splitlines():
        lmp.command(line)
    lmp.close()

    # Keep only the requested pairs. The first frame can be written twice (setup and frame 0).
    wanted = {tuple(sorted(p)): k for k, p in enumerate(request["pairs"])}
    frame_of_step = {}
    series = None
    frame = -1
    with open(bonds) as f:
        for line in f:
            if line.startswith("# Timestep"):
                step = int(line.split()[2])
                if step not in frame_of_step:
                    frame_of_step[step] = len(frame_of_step)
                frame = frame_of_step[step]
                if series is None:
                    series = []
                while len(series) <= frame:
                    series.append(np.zeros(len(wanted), dtype=np.float32))
                series[frame][:] = 0
                continue
            if line.startswith("#") or not line.strip():
                continue
            parts = line.split()
            i = index_of_id[int(parts[0])]
            nb = int(parts[2])
            for j_id, bo in zip(parts[3:3 + nb], parts[4 + nb:4 + 2 * nb]):
                k = wanted.get(tuple(sorted((i, index_of_id[int(j_id)]))))
                if k is not None:
                    series[frame][k] = float(bo)
    values = np.array(series)
    out = {
        "format": "gearsxr-bond-orders",
        "version": 1,
        "trajectory": {"name": os.path.basename(args.dump).removesuffix(".gz"), "sha256": sha},
        "forceField": os.path.basename(args.ffield),
        "numFrames": len(values),
        "pairs": [list(p) for p in request["pairs"]],
        "bondOrders": [[round(float(v), 4) for v in values[:, k]] for k in range(len(wanted))],
    }
    with open(os.path.join(args.review_dir, "bond-orders.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))
    if not args.work:
        shutil.rmtree(work)
    else:
        os.remove(bonds)
    print(f"{len(values)} frames, {len(wanted)} pairs, {(time.time() - started) / 60:.1f} min with {args.threads} threads")


if __name__ == "__main__":
    main()
