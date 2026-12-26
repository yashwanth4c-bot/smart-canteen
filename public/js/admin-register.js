document.getElementById("registerForm").addEventListener("submit", async function (event) {
    event.preventDefault();

    const form = event.currentTarget;
    const submitBtn = form.querySelector("button[type='submit']");
    const name = document.getElementById("adminName").value.trim();
    const canteen = document.getElementById("canteenName").value.trim();
    const email = document.getElementById("email").value.trim().toLowerCase();
    const mobile = document.getElementById("mobile").value.trim();
    const password = document.getElementById("password").value;
    const confirmPasswordEl = document.getElementById("confirmPassword");
    const confirmPassword = confirmPasswordEl.value;

    if (!name || !canteen || !email || !mobile) {
        alert("Please fill in all required fields.");
        return;
    }

    if (!/^[0-9]{10}$/.test(mobile)) {
        alert("Please enter a valid 10-digit mobile number.");
        document.getElementById("mobile").focus();
        return;
    }

    if (password.length < 6) {
        alert("Password must be at least 6 characters long.");
        document.getElementById("password").focus();
        return;
    }

    if (password !== confirmPassword) {
        alert("Passwords do not match!");
        confirmPasswordEl.value = "";
        confirmPasswordEl.focus();
        return;
    }

    // Auto-generate a unique Admin ID since the form doesn't ask for one
    const userCode = `ADM${String(Date.now()).slice(-4)}${Math.floor(1000 + Math.random() * 9000)}`;

    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = "Submitting...";

    try {
        const res = await fetch("/api/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                user_code: userCode,
                full_name: name,
                email,
                department: canteen.slice(0, 80),
                password,
                role: "admin",
            }),
        });

        let data = {};
        try {
            data = await res.json();
        } catch {
            data = {};
        }

        if (!res.ok) {
            alert(data.error || "Registration failed. Please try again.");
            return;
        }

        const assignedId = data.user ? data.user.user_code : userCode;
        alert(
            `${data.message}\n\nYour Admin ID: ${assignedId}\n(You can log in with this ID or your email once approved by an existing admin.)`
        );
        form.reset();
    } catch (err) {
        alert("Cannot reach the server. Make sure 'node server.js' is running.");
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
    }
});