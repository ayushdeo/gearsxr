"""Thermal ReaxFF run of tobermorite 11 Å at 300 K (roadmap milestone 1.5).

Builds the 352-atom repeating cell of public/samples/tobermorite.xyz (the sample is a
2 x 2 x 1 supercell of it: shifting by half of a or half of b maps every atom onto one of the
same element within 0.003 Å) and relaxes it. It then equilibrates at 300 K and 1 atm with the
cell free to change shape (ReaxFF puts the input cell under about -5.8 GPa) and runs the
production trajectory at that volume, writing at the same steps:
  - a LAMMPS dump (id element x y z) for Chapters,
  - fix reaxff/species molecule counts, for the baseline comparison (milestone 1.6).

The cell holds the structure's own interlayer water (5 H2O per Ca4Si6O15(OH)2), so this is
tobermorite with water, not a dry crystal.

Force field: ReaxFF Ca/Si/O/H of Manzano, Pellenq, Ulm, Buehler and van Duin, J. Am. Chem.
Soc. 134, 2208 (2012). It is not committed here; the script downloads the LAMMPS-format file
from a public repository at a fixed commit, or takes --ffield PATH.

Usage (needs: pip install lammps; an MPI runtime, e.g. apt install libmpich12):
    python tools/thermal/run_tobermorite.py                 # 10 ps equilibration + 100 ps production
    python tools/thermal/run_tobermorite.py --ps 2 --equil-ps 1   # quick check
"""

import argparse
import os
import re
import time
import urllib.request

import numpy as np
from lammps import lammps

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE = os.path.join(ROOT, "public", "samples", "tobermorite.xyz")
FFIELD_URL = (
    "https://raw.githubusercontent.com/melissam640/CSCI596-Final-Project/"
    "9b3db06b554b32b742016fd382e077ba473cf865/info/ffield-CaSiOH-lammps.reax.txt"
)
ELEMENTS = ["Ca", "Si", "O", "H"]
MASSES = {"Ca": 40.078, "Si": 28.085, "O": 15.999, "H": 1.008}
TIMESTEP_FS = 0.25  # usual for ReaxFF with water


def repeating_cell(path):
    """Atoms with fractional a and b below 1/2, in a cell of half a and half b."""
    with open(path) as f:
        n = int(f.readline())
        lattice = np.array([float(v) for v in re.search(r'Lattice="([^"]+)"', f.readline()).group(1).split()]).reshape(3, 3)
        rows = [f.readline().split() for _ in range(n)]
    symbols = [r[0] for r in rows]
    xyz = np.array([[float(v) for v in r[1:4]] for r in rows])
    # Shifted by a hair so no atom sits on the cut; every atom and its image
    # half a cell away then fall on opposite sides of it.
    frac = (xyz @ np.linalg.inv(lattice) + 1e-3) % 1.0
    keep = (frac[:, 0] < 0.5) & (frac[:, 1] < 0.5)
    assert keep.sum() * 4 == n, f"expected a quarter of {n} atoms, got {keep.sum()}"
    cell = lattice.copy()
    cell[0] /= 2
    cell[1] /= 2
    sub = frac[keep] * [2, 2, 1]
    return [s for s, k in zip(symbols, keep) if k], sub @ cell, cell


def write_data(path, symbols, xyz, cell):
    (ax, ay, az), (bx, by, bz), (cx, cy, cz) = cell
    assert ay == az == bz == 0, "the cell is lower-triangular, as LAMMPS needs"
    with open(path, "w") as f:
        f.write(f"tobermorite 11 A repeating cell ({len(symbols)} atoms) from public/samples/tobermorite.xyz\n\n")
        f.write(f"{len(symbols)} atoms\n{len(ELEMENTS)} atom types\n\n")
        f.write(f"0 {ax} xlo xhi\n0 {by} ylo yhi\n0 {cz} zlo zhi\n{bx} {cx} {cy} xy xz yz\n\nMasses\n\n")
        for t, el in enumerate(ELEMENTS, 1):
            f.write(f"{t} {MASSES[el]}\n")
        f.write("\nAtoms # charge\n\n")
        for i, (el, (x, y, z)) in enumerate(zip(symbols, xyz), 1):
            f.write(f"{i} {ELEMENTS.index(el) + 1} 0.0 {x:.6f} {y:.6f} {z:.6f}\n")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ps", type=float, default=100.0, help="production length (ps)")
    p.add_argument("--equil-ps", type=float, default=10.0, help="equilibration at 300 K before production (ps)")
    p.add_argument("--dump-fs", type=float, default=10.0, help="save a frame every this many fs")
    p.add_argument("--temperature", type=float, default=300.0)
    p.add_argument("--threads", type=int, default=os.cpu_count() or 1)
    p.add_argument("--ffield", help="ReaxFF parameter file (default: download, see the docstring)")
    p.add_argument("--work", default=os.path.join(ROOT, "tools", "thermal", "work"))
    args = p.parse_args()
    os.makedirs(args.work, exist_ok=True)

    ffield = args.ffield or os.path.join(args.work, "ffield-CaSiOH.reax")
    if not os.path.exists(ffield):
        urllib.request.urlretrieve(FFIELD_URL, ffield)
    symbols, xyz, cell = repeating_cell(SOURCE)
    data = os.path.join(args.work, "tobermorite.data")
    write_data(data, symbols, xyz, cell)

    every = round(args.dump_fs / TIMESTEP_FS)
    equil = round(args.equil_ps * 1000 / TIMESTEP_FS)
    steps = round(args.ps * 1000 / TIMESTEP_FS)
    os.environ["OMP_NUM_THREADS"] = str(args.threads)
    lmp = lammps(cmdargs=["-nocite", "-log", os.path.join(args.work, "log.lammps"), "-screen", "none",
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
neigh_modify every 1 delay 0 check yes
thermo_style custom step temp pe etotal press vol
thermo {max(every * 10, 100)}
min_style cg
minimize 1.0e-6 1.0e-8 500 5000
reset_timestep 0
timestep {TIMESTEP_FS}
velocity all create {args.temperature} 4928459 mom yes rot yes dist gaussian
fix thermostat all npt temp {args.temperature} {args.temperature} 25.0 tri 1.0 1.0 1000.0
run {equil}
unfix thermostat
fix thermostat all nvt temp {args.temperature} {args.temperature} 25.0
reset_timestep 0
fix species all reaxff/species 1 1 {every} {args.work}/species.out element {' '.join(ELEMENTS)}
dump traj all custom {every} {args.work}/tobermorite-300K.dump id element x y z
dump_modify traj element {' '.join(ELEMENTS)} sort id format float %.8g
run {steps}
"""
    started = time.time()
    for line in script.strip().splitlines():
        lmp.command(line)
    temp = lmp.get_thermo("temp")
    lmp.close()
    hours = (time.time() - started) / 3600
    print(f"{len(symbols)} atoms, {args.equil_ps} ps equilibration + {args.ps} ps production at {args.temperature} K, "
          f"frames every {args.dump_fs} fs, final T {temp:.0f} K, {hours:.2f} h with {args.threads} threads")


if __name__ == "__main__":
    main()
