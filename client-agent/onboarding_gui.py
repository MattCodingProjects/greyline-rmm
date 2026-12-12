"""Thin Tkinter first-run setup window for the Greyline agent.

All logic lives in onboarding.py; this module only wires three fields to it.
"""
import threading
import tkinter as tk
from tkinter import ttk

import onboarding


def run_setup() -> bool:
    """Show the Enrollment-Code/Name/Number window. Returns True only on full success
    (token + PSR identity). Blocks until the window closes."""
    root = tk.Tk()
    root.title("Greyline Agent — Set up device")
    root.resizable(False, False)
    state = {"ok": False, "pending_token": ""}

    frm = ttk.Frame(root, padding=20)
    frm.grid()
    ttk.Label(frm, text="Set up this device", font=("", 14, "bold")).grid(column=0, row=0, columnspan=2, pady=(0, 12))

    code_var, name_var, number_var = tk.StringVar(), tk.StringVar(), tk.StringVar()

    ttk.Label(frm, text="Enrollment code").grid(column=0, row=1, sticky="w")
    ttk.Entry(frm, textvariable=code_var, width=30).grid(column=1, row=1, pady=4)

    ttk.Label(frm, text="Name").grid(column=0, row=2, sticky="w")
    ttk.Entry(frm, textvariable=name_var, width=30).grid(column=1, row=2, pady=4)
    ttk.Label(frm, text="Number").grid(column=0, row=3, sticky="w")
    ttk.Entry(frm, textvariable=number_var, width=30).grid(column=1, row=3, pady=4)

    status = ttk.Label(frm, text="", foreground="#555")
    status.grid(column=0, row=4, columnspan=2, pady=(8, 0))
    btn = ttk.Button(frm, text="Set up")
    btn.grid(column=0, row=5, columnspan=2, pady=(12, 4))

    def submit():
        if not (code_var.get().strip() and name_var.get().strip() and number_var.get().strip()):
            status.config(text="All three fields are required.", foreground="#b00")
            return
        btn.config(state="disabled")
        status.config(text="Connecting to Greyline…", foreground="#555")

        def work():
            try:
                result = onboarding.onboard(
                    enrollment_code=code_var.get().strip(),
                    name=name_var.get(),
                    number=number_var.get(),
                    prior_token=state["pending_token"] or None,
                )
            except Exception as e:
                result = onboarding.OnboardResult(ok=False, identity_status="error", message=f"Unexpected error: {e}")
            root.after(0, lambda: done(result))

        threading.Thread(target=work, daemon=True).start()

    def done(result):
        if result.ok:
            label = result.company_name or "Greyline"
            status.config(text=f"✓ Device registered to {label}", foreground="#0a0")
            state["ok"] = True
            root.after(1200, root.destroy)
        else:
            # Carry the pending token forward so a retry that corrects the owner
            # details can prove device possession to the anti-hijack guard.
            if result.identity_status == "pending" and result.token:
                state["pending_token"] = result.token
            status.config(text=result.message, foreground="#b00")
            btn.config(state="normal")

    btn.config(command=submit)
    root.mainloop()
    return state["ok"]


def show_already_installed() -> None:
    root = tk.Tk()
    root.title("Greyline Agent")
    frm = ttk.Frame(root, padding=24)
    frm.grid()
    ttk.Label(frm, text="Greyline Agent is installed and running ✓", font=("", 12)).grid()
    ttk.Button(frm, text="Close", command=root.destroy).grid(pady=(12, 0))
    root.mainloop()


def show_upgraded() -> None:
    root = tk.Tk()
    root.title("Greyline Agent")
    frm = ttk.Frame(root, padding=24)
    frm.grid()
    ttk.Label(frm, text="Greyline Agent updated and restarted ✓", font=("", 12)).grid()
    ttk.Button(frm, text="Close", command=root.destroy).grid(pady=(12, 0))
    root.mainloop()
