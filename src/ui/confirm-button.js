// Two-tap confirm without a modal: first tap arms the button ("Sure? tap again"),
// a second tap within `ms` runs the action. Keeps a live mic session uninterrupted.

export function armConfirm(btn, action, { armedText = "Tap again to clear", ms = 3000 } = {}) {
  const idle = btn.innerHTML;
  let timer = 0;
  const disarm = () => {
    clearTimeout(timer);
    btn.classList.remove("is-armed");
    btn.innerHTML = idle;
  };
  btn.addEventListener("click", () => {
    if (btn.classList.contains("is-armed")) {
      disarm();
      action();
      return;
    }
    btn.classList.add("is-armed");
    btn.textContent = armedText;
    timer = setTimeout(disarm, ms);
  });
}
