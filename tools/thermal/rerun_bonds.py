"""ReaxFF's own bonds for every frame of the thermal run (roadmap milestone 1.6).

fix reaxff/species, run alongside the trajectory, only writes molecule counts. To say which
atoms a species change involves, this re-reads the dump with LAMMPS `rerun`, recomputes the
ReaxFF bond orders on each saved frame with the same force field, and writes every bond whose
order is at least the species cutoff (0.3, fix reaxff/species' default) as a change list:

    F <frame> <step>              a frame
    + <id> <id> <bond order>      a bond that is new in this frame (all bonds in frame 0)
    - <id> <id> <bond order>      a bond that is gone in this frame (its order now)

Atom ids are LAMMPS ids (1-based). Usage, after run_tobermorite.py:
    python tools/thermal/rerun_bonds.py                    # tools/thermal/work/reaxff-bonds.txt
    python tools/thermal/rerun_bonds.py --frames 200       # first 200 frames only, for a check
"""

import argparse
import os
import time

from lammps import lammps

HERE = os.path.dirname(os.path.abspath(__file__))
ELEMENTS = ["Ca", "Si", "O", "H"]
CUTOFF = 0.3


def read_bond_blocks(path):
    """Yields (step, {(i, j): bond order}) for each block of a fix reaxff/bonds file."""
    step, bonds = None, {}
    with open(path) as f:
        for line in f:
            if line.startswith("# Timestep"):
                if step is not None:
                    yield step, bonds
                step, bonds = int(line.split()[2]), {}
                continue
            if line.startswith("#") or not line.strip():
                continue
            # id type nb id_1 ... id_nb mol bo_1 ... bo_nb abo nlp q
            v = line.split()
            i, nb = int(v[0]), int(v[2])
            partners = v[3:3 + nb]
            orders = v[4 + nb:4 + 2 * nb]
            for j, bo in zip(partners, orders):
                j, bo = int(j), float(bo)
                if i < j and bo >= CUTOFF:
                    bonds[(i, j)] = bo
    if step is not None:
        yield step, bonds


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--work", default=os.path.join(HERE, "work"))
    p.add_argument("--dump", default="tobermorite-300K.dump")
    p.add_argument("--every", type=int, default=40, help="steps between saved frames (10 fs / 0.25 fs)")
    p.add_argument("--frames", type=int, default=0, help="stop after this many frames (0: all)")
    p.add_argument("--threads", type=int, default=4)
    args = p.parse_args()

    data = os.path.join(args.work, "tobermorite.data")
    ffield = os.path.join(args.work, "ffield-CaSiOH.reax")
    dump = os.path.join(args.work, args.dump)
    raw = os.path.join(args.work, "reaxff-bonds.raw")
    out = os.path.join(args.work, "reaxff-bonds.txt")
    last = (args.frames - 1) * args.every if args.frames else None

    os.environ["OMP_NUM_THREADS"] = str(args.threads)
    lmp = lammps(cmdargs=["-nocite", "-log", os.path.join(args.work, "log.rerun"), "-screen", "none",
                          "-sf", "omp", "-pk", "omp", str(args.threads)])
    script = f"""
units real
atom_style charge
boundary p p p
box tilt large
read_data {data}
pair_style reaxff NULL checkqeq yes safezone 3.0 mincap 150
pair_coeff * * {ffield} {' '.join(ELEMENTS)}
fix qeq all qeq/reaxff 1 0.0 10.0 1.0e-6 reaxff maxiter 400
neighbor 2.0 bin
fix bonds all reaxff/bonds {args.every} {raw}
rerun {dump} {'' if last is None else f'last {last}'} dump x y z box yes
"""
    started = time.time()
    for line in script.strip().splitlines():
        lmp.command(line)
    lmp.close()
    seconds = time.time() - started

    previous, frames, seen = {}, 0, set()
    with open(out, "w") as f:
        f.write(f"# ReaxFF bonds with bond order >= {CUTOFF}, recomputed from {args.dump} with rerun\n")
        for step, bonds in read_bond_blocks(raw):
            if step in seen:  # rerun writes the first frame twice (setup and step 0)
                continue
            seen.add(step)
            frame = frames
            f.write(f"F {frame} {step}\n")
            for key in sorted(bonds.keys() - previous.keys()):
                f.write(f"+ {key[0]} {key[1]} {bonds[key]:.3f}\n")
            for key in sorted(previous.keys() - bonds.keys()):
                f.write(f"- {key[0]} {key[1]}\n")
            previous, frames = bonds, frames + 1
    os.remove(raw)
    print(f"{frames} frames, {seconds / 60:.1f} min, {len(previous)} bonds in the last frame -> {out}")


if __name__ == "__main__":
    main()
