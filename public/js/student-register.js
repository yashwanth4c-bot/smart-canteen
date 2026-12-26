document.getElementById("registerForm").addEventListener("submit", async function (event) {
    event.preventDefault();

    const form = event.currentTarget;
    const submitBtn = form.querySelector("button[type='submit']");
    const regNo = document.getElementById("regNo").value.trim().toUpperCase();
    const fullName = document.getElementById("studentName").value.trim();
    const department = document.getElementById("department").value.trim();
    const email = document.getElementById("email").value.trim().toLowerCase();
    const password = document.getElementById("password").value;
    const confirmPasswordEl = document.getElementById("confirmPassword");
    const confirmPassword = confirmPasswordEl.value;

    if (!regNo || !fullName || !department) {
        alert("Please fill in your register number, full name, and department.");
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

    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = "Creating Account...";

    try {
        const res = await fetch("/api/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                user_code: regNo,
                full_name: fullName,
                department: department.slice(0, 80),
                email: email || null,
                password,
                role: "student",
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

        if (data.token && data.user) {
            localStorage.setItem("authToken", data.token);
            localStorage.setItem("currentUser", JSON.stringify(data.user));
            localStorage.setItem("userRole", data.user.role);
            localStorage.setItem("studentRegNo", data.user.user_code);
            if (data.user.email) {
                localStorage.setItem("studentEmail", data.user.email);
            } else {
                localStorage.removeItem("studentEmail");
            }
            localStorage.removeItem("adminId");

            alert(`Welcome, ${data.user.full_name}!\n\nYour account (${data.user.user_code}) is ready.`);
            window.location.href = "stu-dash.html";
        } else {
            alert(data.message || "Registration successful! Please sign in.");
            window.location.href = "index.html";
        }
    } catch (err) {
        alert("Cannot reach the server. Make sure 'node server.js' is running.");
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
    }
});