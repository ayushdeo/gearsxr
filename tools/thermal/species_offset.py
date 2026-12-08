"""Which saved positions fix reaxff/species' counts belong to (roadmap milestone 1.6).

Rebuilding fix reaxff/species' counts from the dump (rerun_bonds.py) matches species.out on
98% of frames, not all. This finds out why. It continues the thermal run for a short stretch,
saving positions at every MD step and fix reaxff/species counts every 40 steps, then recomputes
the species at every saved step with `rerun` and compares each count with the recomputed
species one step before, at, and one step after the step it is labelled with.

Writes <work>/species-offset.json, which species_baseline.ts reads. Usage, after
run_tobermorite.py:
    python tools/thermal/species_offset.py            # 8000 steps (2 ps), about 8 minutes on 4 threads
"""

import argparse
import json
import os
import shutil
import tempfile

from lammps import lammps

HERE = os.path.dirname(os.path.abspath(__file__))
ELEMENTS = "Ca Si O H"


def read_species(path):
    out, names = {}, []
    with open(path) as f:
        for line in f:
            if line.startswith("#"):
                names = line.split()[4:]
                continue
            v = line.split()
            if v:
                out[int(v[0])] = tuple(sorted(zip(names, v[3:])))
    return out


def run(work, threads, script):
    os.environ["OMP_NUM_THREADS"] = str(threads)
    lmp = lammps(cmdargs=["-nocite", "-log", "none", "-screen", "none", "-sf", "omp", "-pk", "omp", str(threads)])
    head = f"""
units real
atom_style charge
boundary p p p
box tilt large
read_data {work}/tobermorite.data
pair_style reaxff NULL checkqeq yes safezone 3.0 mincap 150
pair_coeff * * {work}/ffield-CaSiOH.reax {ELEMENTS}
fix qeq all qeq/reaxff 1 0.0 10.0 1.0e-6 reaxff maxiter 400
neighbor 2.0 bin
"""
    for line in (head + script).strip().splitlines():
        lmp.command(line)
    lmp.close()


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--work", default=os.path.join(HERE, "work"))
    p.add_argument("--dump", default="tobermorite-300K.dump")
    p.add_argument("--start", type=int, default=400000, help="step of the saved frame to continue from")
    p.add_argument("--steps", type=int, default=8000)
    p.add_argument("--threads", type=int, default=4)
    args = p.parse_args()
    tmp = tempfile.mkdtemp()
    try:
        every = os.path.join(tmp, "every.dump")
        run(args.work, args.threads, f"""
neigh_modify every 1 delay 0 check yes
read_dump {args.work}/{args.dump} {args.start} x y z box yes
velocity all create 300 4928459 mom yes rot yes dist gaussian
timestep 0.25
fix thermostat all nvt temp 300 300 25.0
fix species all reaxff/species 1 1 40 {tmp}/live.out element {ELEMENTS}
dump traj all custom 1 {every} id element x y z
dump_modify traj element {ELEMENTS} sort id format float %.8g
run {args.steps}
""")
        # rerun allocates ReaxFF's neighbor memory on its first frame; the data file's frame needs
        # less than the dense saved frames, and ReaxFF only grows it between frames. So the
        # stretch is preceded by the first saved frame of the run, numbered one step earlier.
        combined = os.path.join(tmp, "combined.dump")
        with open(os.path.join(args.work, args.dump)) as src, open(combined, "w") as out:
            lines = [next(src) for _ in range(9)]
            natoms = int(lines[3])
            lines += [next(src) for _ in range(natoms)]
            lines[1] = f"{args.start - 1}\n"
            out.writelines(lines)
            with open(every) as e:
                shutil.copyfileobj(e, out)
        run(args.work, args.threads, f"""
fix species all reaxff/species 1 1 1 {tmp}/rerun.out element {ELEMENTS}
rerun {combined} dump x y z box yes
""")
        live = read_species(os.path.join(tmp, "live.out"))
        recomputed = read_species(os.path.join(tmp, "rerun.out"))
    finally:
        shutil.rmtree(tmp)

    result = {"steps": args.steps, "start": args.start, "offsets": {}}
    for offset in (-1, 0, 1):
        compared = [s for s in live if s > args.start and s + offset in recomputed]
        agree = sum(live[s] == recomputed[s + offset] for s in compared)
        result["offsets"][str(offset)] = {"agree": agree, "of": len(compared)}
        print(f"species.out at step N vs recomputed at N{offset:+d}: {agree} of {len(compared)}")
    with open(os.path.join(args.work, "species-offset.json"), "w") as f:
        json.dump(result, f, indent=1)


if __name__ == "__main__":
    main()
