from pathlib import Path
import sys

sys.path.append(str(Path(__file__).resolve().parents[1]))

from limotion_controller import LimotionConfig, LimotionController


def print_state(controller, ser, title):
    values = controller.read_all(ser)
    print(f"\n{title}")
    ordered_keys = [
        "pos",
        "status",
        "homing",
        "ini_pos",
        "fin_pos",
        "vel",
        "acc",
    ]
    for key in ordered_keys:
        print(f"- {key}: {values[key]}")
    return values


def main():
    controller = LimotionController(LimotionConfig(port="COM2"))

    with controller.open() as ser:
        before = print_state(controller, ser, "Initial state")

        print("\nThis test uses raw controller values only.")
        print("Use explicit absolute points to verify ini/fin motion behavior.")

        default_ini = before["ini_pos"]
        default_fin = before["fin_pos"]
        default_vel = before["vel"]
        default_acc = before["acc"]

        raw_ini = input(f"ini_pos raw [default {default_ini}]: ").strip()
        raw_fin = input(f"fin_pos raw [default {default_fin}]: ").strip()
        raw_vel = input(f"vel raw [default {default_vel}]: ").strip()
        raw_acc = input(f"acc raw [default {default_acc}]: ").strip()

        ini_pos = int(raw_ini) if raw_ini else default_ini
        fin_pos = int(raw_fin) if raw_fin else default_fin
        vel = int(raw_vel) if raw_vel else default_vel
        acc = int(raw_acc) if raw_acc else default_acc

        print("\nPlanned temporary parameters:")
        print(f"- current_pos: {before['pos']}")
        print(f"- ini_pos: {ini_pos}")
        print(f"- fin_pos: {fin_pos}")
        print(f"- vel: {vel}")
        print(f"- acc: {acc}")
        print("\nCommands:")
        print("1. Set parameters only")
        print("2. Set parameters and move to fin_pos")
        print("3. Set parameters and move to ini_pos")
        print("4. Stop only")
        choice = input("Select 1, 2, 3, or 4: ").strip()

        if choice == "4":
            response = controller.stop(ser)
            print(f"Stop response: {response!r}")
            print_state(controller, ser, "State after stop")
            return

        if choice not in {"1", "2", "3"}:
            print("No command sent.")
            return

        controller.configure_motion_raw(ser, ini_pos=ini_pos, fin_pos=fin_pos, vel=vel, acc=acc)

        configured = print_state(controller, ser, "State after parameter update")
        print("\nParameter verification")
        print(f"- requested ini_pos: {ini_pos}")
        print(f"- stored ini_pos   : {configured['ini_pos']}")
        print(f"- requested fin_pos: {fin_pos}")
        print(f"- stored fin_pos   : {configured['fin_pos']}")
        print(f"- requested vel    : {vel}")
        print(f"- stored vel       : {configured['vel']}")
        print(f"- requested acc    : {acc}")
        print(f"- stored acc       : {configured['acc']}")
        print(f"- current-to-ini   : {configured['ini_pos'] - configured['pos']}")
        print(f"- current-to-fin   : {configured['fin_pos'] - configured['pos']}")

        if choice == "1":
            print("\nParameter update complete. No move command sent.")
            return

        confirm = input("Type MOVE to send the move command: ").strip()
        if confirm != "MOVE":
            print("Move cancelled.")
            return

        if choice == "2":
            result = controller.move_to_fin_and_wait(
                ser,
                poll_interval_s=0.5,
                timeout_s=180.0,
                stable_reads_required=3,
                require_motion_start=True,
            )
            print(f"Move-to-fin completed: {result['completed']}")
        else:
            result = controller.move_to_ini_and_wait(
                ser,
                poll_interval_s=0.5,
                timeout_s=180.0,
                stable_reads_required=3,
                require_motion_start=True,
            )
            print(f"Move-to-ini completed: {result['completed']}")

        print(f"- target_pos: {result['target_pos']}")
        print(f"- final_pos : {result['final_pos']}")
        print(f"- remaining : {result['remaining']}")

        print_state(controller, ser, "Final state")


if __name__ == "__main__":
    main()
