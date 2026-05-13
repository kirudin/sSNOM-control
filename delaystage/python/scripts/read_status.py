from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1]))

from limotion_controller import LimotionConfig, LimotionController


def main():
    controller = LimotionController(LimotionConfig(port="COM2"))
    with controller.open() as ser:
        values = controller.read_all(ser)

    print("Limotion status")
    for key, value in values.items():
        print(f"- {key}: {value}")


if __name__ == "__main__":
    main()
