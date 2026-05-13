from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1]))

from limotion_controller import LimotionConfig, LimotionController


def main():
    controller = LimotionController(LimotionConfig(port="COM2"))

    with controller.open() as ser:
        before = controller.read_all(ser)
        print("Before move:")
        for key, value in before.items():
            print(f"- {key}: {value}")

        print("\nThis script does not change parameters automatically.")
        print("It only issues a move command to the currently configured target.")
        print("Current target range:")
        print(f"- ini_pos: {before['ini_pos']}")
        print(f"- fin_pos: {before['fin_pos']}")
        print("\nChoose one command:")
        print("1. Move to ini_pos")
        print("2. Move to fin_pos")
        print("3. Stop")
        choice = input("Select 1, 2, or 3: ").strip()

        if choice == "1":
            response = controller.move_to_ini(ser)
            print(f"Move-to-ini response: {response!r}")
        elif choice == "2":
            response = controller.move_to_fin(ser)
            print(f"Move-to-fin response: {response!r}")
        elif choice == "3":
            response = controller.stop(ser)
            print(f"Stop response: {response!r}")
        else:
            print("No command sent.")
            return

        after = controller.read_all(ser)
        print("\nAfter command:")
        for key, value in after.items():
            print(f"- {key}: {value}")


if __name__ == "__main__":
    main()
