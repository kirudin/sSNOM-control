import time
from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1]))

from limotion_controller import LimotionConfig, LimotionController


def main():
    controller = LimotionController(LimotionConfig(port="COM2"))

    with controller.open() as ser:
        before = controller.read_all(ser)
        print("Before homing:")
        for key, value in before.items():
            print(f"- {key}: {value}")

        print("\nThis will send the homing command to the controller.")
        print("Make sure the stage can move safely to its home position.")
        confirm = input("Type HOME to continue: ").strip()
        if confirm != "HOME":
            print("Homing cancelled.")
            return

        response = controller.start_homing(ser)
        print(f"\nHoming command response: {response!r}")

        print("\nPolling homing/status values for up to 20 seconds...")
        started = time.time()
        while time.time() - started < 20:
            homing = controller.read_homing(ser)
            status = controller.read_status(ser)
            pos = controller.read_pos(ser)
            elapsed = time.time() - started
            print(f"t={elapsed:5.1f}s | homing={homing} | status={status} | pos={pos}")
            time.sleep(0.5)

        after = controller.read_all(ser)
        print("\nAfter homing poll:")
        for key, value in after.items():
            print(f"- {key}: {value}")


if __name__ == "__main__":
    main()
