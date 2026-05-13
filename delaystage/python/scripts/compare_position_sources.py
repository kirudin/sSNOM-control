import time
from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1]))

from limotion_controller import LimotionConfig, LimotionController


def print_snapshot(controller, ser, title):
    pos = controller.read_pos(ser)
    encoder = controller.read_encoder(ser)
    ini_pos = controller.read_ini_pos(ser)
    fin_pos = controller.read_fin_pos(ser)
    status = controller.read_status(ser)
    homing = controller.read_homing(ser)

    print(f"\n{title}")
    print(f"- read_pos(M4100)   : {pos} ({controller.counts_to_mm(pos):.3f} mm)")
    print(f"- encoder(M111)     : {encoder} ({controller.counts_to_mm(encoder):.3f} mm)")
    print(f"- ini_pos(M4021)    : {ini_pos} ({controller.counts_to_mm(ini_pos):.3f} mm)")
    print(f"- fin_pos(M4022)    : {fin_pos} ({controller.counts_to_mm(fin_pos):.3f} mm)")
    print(f"- status(M4102)     : {status}")
    print(f"- homing(M4000)     : {homing}")


def main():
    controller = LimotionController(LimotionConfig(port="COM2"))

    with controller.open() as ser:
        print_snapshot(controller, ser, "Initial snapshot")

        repeat = input("\nRepeat polling? [y/N]: ").strip().lower()
        if repeat != "y":
            return

        duration_raw = input("Polling duration in seconds [default 10]: ").strip()
        interval_raw = input("Polling interval in seconds [default 0.5]: ").strip()

        duration = float(duration_raw) if duration_raw else 10.0
        interval = float(interval_raw) if interval_raw else 0.5

        print("\nPolling both position sources...\n")
        started = time.time()
        while time.time() - started < duration:
            elapsed = time.time() - started
            pos = controller.read_pos(ser)
            encoder = controller.read_encoder(ser)
            status = controller.read_status(ser)
            print(
                f"t={elapsed:4.1f}s | "
                f"M4100={pos:>6d} ({controller.counts_to_mm(pos):7.3f} mm) | "
                f"M111={encoder:>6d} ({controller.counts_to_mm(encoder):7.3f} mm) | "
                f"status={status}"
            )
            time.sleep(interval)

        print_snapshot(controller, ser, "Final snapshot")


if __name__ == "__main__":
    main()
