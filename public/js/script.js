let selectedRole = "student";

function selectRole(role) {
    selectedRole = role;

    const studentBtn = document.getElementById("studentBtn");
    const adminBtn = document.getElementById("adminBtn");
    const loginLabel = document.getElementById("loginLabel");
    const loginId = document.getElementById("loginId");
    const adminRegister = document.getElementById("adminRegister");

    studentBtn.classList.toggle("active", role === "student");
    adminBtn.classList.toggle("active", role === "admin");

    if (role === "student") {
        loginLabel.textContent = "Register Number or Email";
        loginId.placeholder = "Enter Register Number or Email";
        adminRegister.style.display = "block";
        adminRegister.innerHTML = 'New Student? <a href="student-register.html">Register Here</a>';
    } else {
        loginLabel.textContent = "Admin ID or Email";
        loginId.placeholder = "Enter Admin ID or Email";
        adminRegister.style.display = "block";
        adminRegister.innerHTML = 'New Admin? <a href="admin-register.html">Register Here</a>';
    }

    loginId.value = "";
}

document.getElementById("loginForm").addEventListener("submit", async function (event) {
    event.preventDefault();

    const loginId = document.getElementById("loginId").value.trim();
    const password = document.getElementById("password").value;
    const submitBtn = event.currentTarget.querySelector(".login-btn");

    if (!loginId || !password) {
        alert("Please fill in all fields.");
        return;
    }

    const originalText = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = "SIGNING IN...";

    try {
        const res = await fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                identifier: loginId,
                password,
                role: selectedRole,
            }),
        });

        let data = {};
        try {
            data = await res.json();
        } catch {
            data = {};
        }

        if (!res.ok) {
            alert(data.error || "Login failed. Please try again.");
            return;
        }

        // Save JWT and user info from MySQL
        localStorage.setItem("authToken", data.token);
        localStorage.setItem("currentUser", JSON.stringify(data.user));
        localStorage.setItem("userRole", data.user.role);

        // Keep existing dashboard keys in sync until Step 6C
        if (data.user.role === "student") {
            localStorage.setItem("studentRegNo", data.user.user_code);
            if (data.user.email) {
                localStorage.setItem("studentEmail", data.user.email);
            } else {
                localStorage.removeItem("studentEmail");
            }
            localStorage.removeItem("adminId");
            window.location.href = "stu-dash.html";
        } else {
            localStorage.setItem("adminId", data.user.user_code);
            localStorage.removeItem("studentRegNo");
            localStorage.removeItem("studentEmail");
            window.location.href = "admin-dash.html";
        }
    } catch (err) {
        alert("Cannot reach the server. Make sure 'node server.js' is running.");
    } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = originalText;
    }
});

// Sync initial UI state on page load
selectRole("student");