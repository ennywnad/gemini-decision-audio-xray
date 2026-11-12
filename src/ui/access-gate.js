import { accessCode, checkAccessCode } from "../api.js";

/** Shows the access-code dialog until a valid code is entered. Resolves when unlocked. */
export function requireAccessCode() {
  const dialog = document.getElementById("gate");
  const form = document.getElementById("gate-form");
  const input = document.getElementById("gate-input");
  const error = document.getElementById("gate-error");
  const submit = document.getElementById("gate-submit");

  return new Promise((resolve) => {
    error.hidden = true;
    input.value = "";
    dialog.addEventListener("cancel", (e) => e.preventDefault()); // not dismissible
    form.onsubmit = async (e) => {
      e.preventDefault();
      submit.disabled = true;
      accessCode.set(input.value.trim());
      try {
        await checkAccessCode();
        dialog.close();
        resolve();
      } catch {
        accessCode.clear();
        error.hidden = false;
        input.select();
      } finally {
        submit.disabled = false;
      }
    };
    dialog.showModal();
    input.focus();
  });
}
