const endpoint = "https://pbwgvyhchpzmgqjyqxzv.supabase.co/functions/v1/marsellex-account/";
const tokenKey = "marsellex-session";
const element = (id) => document.getElementById(id);
const accountDialog = element("account");
const profileDialog = element("profile");
const accountForm = element("account-form");
const loginField = element("account-login");
const passwordField = element("account-password");
const submit = element("account-submit");
const accountStatus = element("account-status");
const profileStatus = element("profile-status");
const avatarImage = element("profile-avatar");
const avatarInput = element("avatar-file");
const removeAvatar = element("remove-avatar");
let mode = "login";
let accessToken = sessionStorage.getItem(tokenKey) || "";

async function request(route, options = {}) {
  const headers = new Headers(options.headers);
  if (accessToken) headers.set("Authorization", "Bearer " + accessToken);
  const response = await fetch(endpoint + route, { ...options, headers });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || "Сервис временно недоступен.");
    error.status = response.status;
    throw error;
  }
  return result;
}

function setMode(nextMode) {
  mode = nextMode;
  const registering = nextMode === "register";
  element("account-title").textContent = registering ? "Регистрация" : "Вход";
  submit.textContent = registering ? "Зарегистрироваться" : "Войти";
  passwordField.autocomplete = registering ? "new-password" : "current-password";
  accountStatus.textContent = "";
}

function showProfile(profile) {
  element("open-login").hidden = Boolean(profile);
  element("open-register").hidden = Boolean(profile);
  element("open-profile").hidden = !profile;
  element("profile-login").textContent = profile?.login || "";
  const avatar = profile?.avatar;
  avatarImage.hidden = !avatar;
  removeAvatar.hidden = !avatar;
  if (avatar) avatarImage.src = avatar;
  else avatarImage.removeAttribute("src");
}

function clearSession() {
  accessToken = "";
  sessionStorage.removeItem(tokenKey);
  showProfile(null);
}

const openers = new WeakMap();
document.querySelectorAll('button[aria-haspopup="dialog"]').forEach((button) => {
  const dialog = element(button.getAttribute("aria-controls"));
  button.addEventListener("click", () => {
    if (button.dataset.mode) setMode(button.dataset.mode);
    openers.set(dialog, button);
    dialog.showModal();
  });
});
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("close", () => {
    const opener = openers.get(dialog);
    if (opener && !opener.hidden) opener.focus();
  });
});

accountDialog.addEventListener("close", () => {
  accountForm.reset();
  accountStatus.textContent = "";
});

accountForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  if (new TextEncoder().encode(passwordField.value).length > 72) {
    accountStatus.textContent = "Слишком длинный пароль. Используйте не более 72 байт.";
    return;
  }
  const submittedMode = mode;
  submit.disabled = true;
  accountStatus.textContent = "";
  try {
    const profile = await request(submittedMode, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ login: loginField.value, password: passwordField.value }),
    });
    if (submittedMode === "register") {
      if (!accountDialog.open) return;
      setMode("login");
      loginField.value = profile.login;
      passwordField.value = "";
      passwordField.focus();
      accountStatus.textContent = "Аккаунт создан. Войди с новым паролем.";
      return;
    }
    accessToken = profile.token;
    sessionStorage.setItem(tokenKey, accessToken);
    showProfile(profile);
    accountDialog.close();
    element("open-profile").focus();
  } catch (error) {
    accountStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

async function compressAvatar(file) {
  if (file.size > 15_000_000) throw new Error("Выберите исходное фото до 15 МБ.");
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  try {
    const crop = Math.min(image.width, image.height);
    for (const size of [144, 112, 80, 56, 32]) {
      canvas.width = canvas.height = size;
      ctx.fillStyle = "#141619";
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, size, size);
      for (const quality of [.84, .64, .44, .24]) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob?.type === "image/jpeg" && blob.size <= 10_000) return blob;
      }
    }
  } finally {
    image.close();
  }
  throw new Error("Не удалось сжать фото до 10 КБ.");
}

async function changeAvatar(method, file) {
  avatarInput.disabled = removeAvatar.disabled = true;
  profileStatus.textContent = "";
  try {
    const body = method === "PUT" ? await compressAvatar(file) : undefined;
    const profile = await request("avatar", { method, body });
    showProfile(profile);
    profileStatus.textContent = method === "PUT" ? "Аватар сохранён." : "Аватар удалён.";
  } catch (error) {
    if (error.status === 401) {
      clearSession();
      profileDialog.close();
      element("open-login").click();
      accountStatus.textContent = "Сеанс истёк. Войди снова.";
    } else {
      profileStatus.textContent = error.message;
    }
  } finally {
    avatarInput.disabled = removeAvatar.disabled = false;
    avatarInput.value = "";
  }
}

avatarInput.addEventListener("change", () => {
  if (avatarInput.files[0]) changeAvatar("PUT", avatarInput.files[0]);
});
removeAvatar.addEventListener("click", () => changeAvatar("DELETE"));

element("logout").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await request("logout", { method: "POST" });
  } catch (error) {
    if (error.status !== 401) {
      profileStatus.textContent = error.message;
      return;
    }
  } finally {
    button.disabled = false;
  }
  clearSession();
  profileDialog.close();
  element("open-login").focus();
});

if (accessToken) {
  request("profile").then(showProfile).catch((error) => {
    if (error.status === 401 || error.status === 403) clearSession();
  });
}
