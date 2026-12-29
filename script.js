const totalAssets = 66000000;

function formatRupiah(amount) {
    const value = Math.floor(amount);
    const sign = value < 0 ? "-" : "";

    return sign + "Rp" +
        Math.abs(value).toLocaleString("id-ID");
}

function calculateBudget() {
    const monthlyBudget = parseAmount(
        document.getElementById("monthly-budget").value
    );

    const totalExpenses = parseAmount(
        document.getElementById("total-expenses").value
    );

    const today = new Date();

    const daysInMonth = new Date(
        today.getFullYear(),
        today.getMonth() + 1,
        0
    ).getDate();

    const remainingDays = daysInMonth - today.getDate() + 1;
    const remainingBudget = monthlyBudget - totalExpenses;

    const dailyBudget = Math.max(0, remainingBudget) / remainingDays;

    document.querySelector(".budget h2").textContent =
        formatRupiah(dailyBudget);
        document.getElementById("remaining-budget").textContent =
    formatRupiah(remainingBudget);
    document.getElementById("remaining-budget")
    .classList.toggle("expense", remainingBudget < 0);

document.getElementById("remaining-days").textContent =
    remainingDays + " days";
}

document.querySelector(".balance h2").textContent =
    formatRupiah(totalAssets);

document.getElementById("save-budget")
    .addEventListener("click", calculateBudget);

calculateBudget();

const currentMonth = new Date();

const budgetKey = "shmoney-budget-" +
    currentMonth.getFullYear() + "-" +
    (currentMonth.getMonth() + 1);

const savedBudget = localStorage.getItem(budgetKey);

if (savedBudget) {
    const data = JSON.parse(savedBudget);

    document.getElementById("monthly-budget").value =
        data.monthlyBudget;

    document.getElementById("total-expenses").value =
        data.totalExpenses;

    calculateBudget();
}

document.getElementById("save-budget").addEventListener("click", function () {
    const data = {
        monthlyBudget: document.getElementById("monthly-budget").value,
        totalExpenses: document.getElementById("total-expenses").value
    };

    localStorage.setItem(budgetKey, JSON.stringify(data));
});

const navButtons = document.querySelectorAll("nav button");
const pages = document.querySelectorAll(".page");

navButtons.forEach(function (button) {
    button.addEventListener("click", function () {

        pages.forEach(function (page) {
            page.hidden = true;
        });

        const targetPage = button.dataset.page;

        document.getElementById(targetPage).hidden = false;

    });
});

const accounts = JSON.parse(
    localStorage.getItem("shmoney-accounts") || "[]"
);

let editingAccountId = null;
function renderAccounts() {
    const accountList = document.getElementById("account-list");
    accountList.innerHTML = "";

    let total = 0;

    accounts.forEach(function (account) {
        total += account.balance;

        const card = document.createElement("div");
        card.className = "account-card";

        const name = document.createElement("h3");
        name.textContent = account.name;

        const balance = document.createElement("p");
        balance.textContent = formatRupiah(account.balance);

        const editButton = document.createElement("button");
editButton.textContent = "Edit";
editButton.className = "edit-account";

editButton.addEventListener("click", function () {
    editingAccountId = account.id;

    document.getElementById("account-name").value = account.name;
    document.getElementById("account-type").value = account.type;
    document.getElementById("account-balance").value = account.balance.toLocaleString("id-ID");

    document.getElementById("add-account").textContent = "Save Changes";

    const form = document.getElementById("account-form");

form.open = true;
form.querySelector("summary").textContent = "Edit Account";

form.scrollIntoView({
    behavior: "smooth",
    block: "nearest"
});
});

const deleteButton = document.createElement("button");
deleteButton.textContent = "Delete";
deleteButton.className = "delete-account";

deleteButton.addEventListener("click", function () {

    if (!confirm("Delete " + account.name + "?")) {
        return;
    }

    const index = accounts.findIndex(
        a => a.id === account.id
    );

    accounts.splice(index, 1);

    localStorage.setItem(
        "shmoney-accounts",
        JSON.stringify(accounts)
    );

    if (editingAccountId === account.id) {
        editingAccountId = null;

        document.getElementById("account-name").value = "";
        document.getElementById("account-balance").value = "";
        document.getElementById("add-account").textContent = "Add Account";
    }

    renderAccounts();
});

const actions = document.createElement("div");
actions.className = "account-actions";
actions.append(editButton, deleteButton);

card.append(name, balance, actions);
        accountList.appendChild(card);
    });

    document.querySelector(".balance h2").textContent =
        formatRupiah(total);
        const availableFunds = accounts
    .filter(account => account.type !== "Investment")
    .reduce((sum, account) => sum + account.balance, 0);

document.getElementById("available-funds").textContent =
    formatRupiah(availableFunds);
}

document.getElementById("add-account").addEventListener("click", function () {

    const name = document.getElementById("account-name").value.trim();
    const type = document.getElementById("account-type").value;
    const balanceInput = document.getElementById("account-balance");
    const balance = parseAmount(balanceInput.value);

    if (!name || balanceInput.value === "" || balance < 0 || !Number.isFinite(balance)) {
        alert("Please enter a valid account name and balance.");
        return;
    }

    if (editingAccountId !== null) {
    const account = accounts.find(
        a => a.id === editingAccountId
    );

    account.name = name;
    account.type = type;
    account.balance = balance;

} else {
    accounts.push({
        id: Date.now(),
        name: name,
        type: type,
        balance: balance
    });
}

editingAccountId = null;

document.getElementById("add-account").textContent =
    "Add Account";

    localStorage.setItem("shmoney-accounts", JSON.stringify(accounts));

    renderAccounts();

    document.getElementById("account-name").value = "";
    balanceInput.value = "";
    const form = document.getElementById("account-form");

form.open = false;
form.querySelector("summary").textContent = "+ Add Account";
});

renderAccounts();

function parseAmount(value) {
    return Number(value.replace(/\D/g, ""));
}

function formatInput(input) {
    const digits = input.value.replace(/\D/g, "");

    input.value = digits.replace(
        /\B(?=(\d{3})+(?!\d))/g, "."
    );
}

const moneyInputs = [
    "monthly-budget",
    "total-expenses",
    "account-balance"
];

moneyInputs.forEach(function (id) {
    const input = document.getElementById(id);

    input.addEventListener("input", function () {
        formatInput(input);
    });

    formatInput(input);
});
function updateTransactionAccounts() {
    const select = document.getElementById("transaction-account");
    select.innerHTML = "";

    select.add(new Option("Select Account", ""));

    accounts.forEach(function (account) {
        const option = new Option(
            account.name + " - " + formatRupiah(account.balance),
            account.id
        );

        select.add(option);
    });
}

document.querySelector('[data-page="transactions"]')
    .addEventListener("click", updateTransactionAccounts);

const transactionAmount = document.getElementById("transaction-amount");

transactionAmount.addEventListener("input", function () {
    formatInput(transactionAmount);
});

updateTransactionAccounts();

const transactions = JSON.parse(
    localStorage.getItem("shmoney-transactions") || "[]"
);

document.getElementById("save-transaction").addEventListener("click", function () {

    const type = document.getElementById("transaction-type").value;
    const accountId = Number(document.getElementById("transaction-account").value);
    const destinationId = Number(document.getElementById("destination-account").value);
    const category = document.getElementById("transaction-category").value;
    const amount = parseAmount(document.getElementById("transaction-amount").value);
    const note = document.getElementById("transaction-note").value;

    const account = accounts.find(a => a.id === accountId);
    const destination = accounts.find(a => a.id === destinationId);

    if (!account || !Number.isSafeInteger(amount) || amount <= 0) {
        alert("Please enter valid transaction data.");
        return;
    }

    if (type !== "income" && amount > account.balance) {
        alert("Insufficient balance.");
        return;
    }

    if (type === "transfer") {

        if (!destination || destination.id === account.id) {
            alert("Please select a different destination account.");
            return;
        }

        account.balance -= amount;
        destination.balance += amount;

    } else if (type === "expense") {

        account.balance -= amount;

        const expenseInput = document.getElementById("total-expenses");

        expenseInput.value = parseAmount(expenseInput.value) + amount;

        formatInput(expenseInput);

        document.getElementById("save-budget").click();

    } else {
        account.balance += amount;
    }

    transactions.unshift({
        id: Date.now(),
        type: type,
        accountId: accountId,
        accountName: account.name,
        destinationAccountId: type === "transfer" ? destination.id : null,
        destinationAccountName: type === "transfer" ? destination.name : null,
        category: type === "transfer" ? "Transfer" : category,
        amount: amount,
        note: note,
        date: new Date().toISOString()
    });

    localStorage.setItem("shmoney-accounts", JSON.stringify(accounts));
    localStorage.setItem("shmoney-transactions", JSON.stringify(transactions));

    renderAccounts();
    updateTransactionAccounts();
    updateTransferFields();

    document.getElementById("transaction-amount").value = "";
    document.getElementById("transaction-note").value = "";

    alert("Transaction saved!");
});

function renderReports() {
    let income = 0;
    let expenses = 0;

    const today = new Date();
    const list = document.getElementById("transaction-list");

    list.innerHTML = "";

    transactions.forEach(function (transaction) {

        const date = new Date(transaction.date);

        const isCurrentMonth =
            date.getMonth() === today.getMonth() &&
            date.getFullYear() === today.getFullYear();

        if (isCurrentMonth) {
            if (transaction.type === "income") {
                income += transaction.amount;
            } else if (transaction.type === "expense") {
                expenses += transaction.amount;
            }
        }

        const card = document.createElement("div");
        card.className = "transaction-card";

        const details = document.createElement("div");

        const title = document.createElement("h3");
        title.textContent = transaction.note || transaction.category;

        const info = document.createElement("p");
       if (transaction.type === "transfer") {
    info.textContent =
        transaction.accountName + " → " +
        transaction.destinationAccountName;
} else {
    info.textContent =
        transaction.accountName + " • " +
        transaction.category;
}

        const time = document.createElement("p");
        time.textContent = date.toLocaleDateString("id-ID");

        details.append(title, info, time);

        const amount = document.createElement("p");
        amount.className = transaction.type;

        if (transaction.type === "transfer") {
    amount.textContent = formatRupiah(transaction.amount);
} else {
    amount.textContent =
        (transaction.type === "expense" ? "-" : "+") +
        formatRupiah(transaction.amount);
}

        const undoButton = document.createElement("button");
undoButton.textContent = "Undo";
undoButton.className = "delete-account";

undoButton.addEventListener("click", function () {
    undoTransaction(transaction.id);
});

card.append(details, amount, undoButton);
        list.appendChild(card);
    });

    document.getElementById("report-income").textContent =
        formatRupiah(income);

    document.getElementById("report-expenses").textContent =
        formatRupiah(expenses);

    document.getElementById("report-net").textContent =
        formatRupiah(income - expenses);
}

document.querySelector('[data-page="reports"]')
    .addEventListener("click", renderReports);

renderReports();

function updateTransferFields() {
    const type = document.getElementById("transaction-type").value;
    const sourceId = document.getElementById("transaction-account").value;
    const destination = document.getElementById("destination-account");

    const isTransfer = type === "transfer";

    document.getElementById("transfer-destination").hidden = !isTransfer;
    document.getElementById("transaction-category").disabled = isTransfer;

    destination.innerHTML = "";
    destination.add(new Option("Select Destination", ""));

    accounts.forEach(function (account) {
        if (String(account.id) !== sourceId) {
            destination.add(new Option(account.name, account.id));
        }
    });

   document.getElementById("save-transaction").disabled = false;
}

document.getElementById("transaction-type")
    .addEventListener("change", updateTransferFields);

document.getElementById("transaction-account")
    .addEventListener("change", updateTransferFields);

document.querySelector('[data-page="transactions"]')
    .addEventListener("click", updateTransferFields);

updateTransferFields();

function undoTransaction(id) {
    const index = transactions.findIndex(t => t.id === id);

    if (index === -1) return;

    const transaction = transactions[index];

    const account = accounts.find(
        a => a.id === transaction.accountId
    );

    const destination = accounts.find(
        a => a.id === transaction.destinationAccountId
    );

    if (!account || (transaction.type === "transfer" && !destination)) {
        alert("Account no longer exists.");
        return;
    }

    if (transaction.type === "income" && account.balance < transaction.amount) {
        alert("Insufficient balance to undo.");
        return;
    }

    if (transaction.type === "transfer" && destination.balance < transaction.amount) {
        alert("Insufficient balance to undo transfer.");
        return;
    }

    if (!confirm("Undo this transaction?")) return;

    if (transaction.type === "expense") {

        account.balance += transaction.amount;

        const date = new Date(transaction.date);
        const key = "shmoney-budget-" +
            date.getFullYear() + "-" + (date.getMonth() + 1);

        if (key === budgetKey) {
            const input = document.getElementById("total-expenses");

            input.value = Math.max(
                0, parseAmount(input.value) - transaction.amount
            );

            formatInput(input);

            document.getElementById("save-budget").click();

        } else {
            const data = JSON.parse(localStorage.getItem(key) || "null");

            if (data) {
                data.totalExpenses = String(Math.max(
                    0, parseAmount(String(data.totalExpenses)) - transaction.amount
                ));

                localStorage.setItem(key, JSON.stringify(data));
            }
        }

    } else if (transaction.type === "income") {
        account.balance -= transaction.amount;

    } else if (transaction.type === "transfer") {
        account.balance += transaction.amount;
        destination.balance -= transaction.amount;
    }

    transactions.splice(index, 1);

    localStorage.setItem("shmoney-accounts", JSON.stringify(accounts));
    localStorage.setItem("shmoney-transactions", JSON.stringify(transactions));

    renderAccounts();
    renderReports();
}

document.getElementById("export-data").addEventListener("click", function () {

    const data = {};

    Object.keys(localStorage).forEach(function (key) {

        if (key === "shmoney-accounts" ||
            key === "shmoney-transactions" ||
            key.startsWith("shmoney-budget-")) {

            data[key] = localStorage.getItem(key);
        }

    });

    const backup = {
        app: "SHMONEY",
        version: 1,
        exportedAt: new Date().toISOString(),
        data: data
    };

    const blob = new Blob(
        [JSON.stringify(backup, null, 2)],
        { type: "application/json" }
    );

    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");

    link.href = url;
    link.download = "SHMONEY-Backup-" +
        new Date().toLocaleDateString("sv-SE") + ".json";

    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(function () {
        URL.revokeObjectURL(url);
    }, 1000);
});

function isBackupKey(key) {
    return key === "shmoney-accounts" ||
        key === "shmoney-transactions" ||
        /^shmoney-budget-\d{4}-([1-9]|1[0-2])$/.test(key);
}

document.getElementById("import-data").addEventListener("click", function () {
    document.getElementById("backup-file").click();
});

document.getElementById("backup-file").addEventListener("change", async function () {

    const file = this.files[0];

    if (!file) return;

    try {
        const backup = JSON.parse(await file.text());

        if (backup.app !== "SHMONEY" ||
            backup.version !== 1 ||
            !backup.data ||
            typeof backup.data !== "object" ||
            Array.isArray(backup.data)) {

            throw new Error("Invalid SHMONEY backup.");
        }

        const entries = Object.entries(backup.data);

        entries.forEach(function ([key, value]) {

            if (!isBackupKey(key) || typeof value !== "string") {
                throw new Error("Invalid backup data.");
            }

            const parsed = JSON.parse(value);

            if (key.startsWith("shmoney-budget-")) {
                if (!parsed || parsed.monthlyBudget == null ||
                    parsed.totalExpenses == null) {
                    throw new Error("Invalid budget data.");
                }
            } else if (!Array.isArray(parsed)) {
                throw new Error("Invalid account or transaction data.");
            }
        });

        if (!confirm("Restore backup? All existing SHMONEY data will be replaced.")) {
            return;
        }

        Object.keys(localStorage).forEach(function (key) {
            if (isBackupKey(key)) {
                localStorage.removeItem(key);
            }
        });

        entries.forEach(function ([key, value]) {
            localStorage.setItem(key, value);
        });

        alert("Backup restored successfully!");
        location.reload();

    } catch (error) {
        alert("Restore failed: " + error.message);
    } finally {
        this.value = "";
    }
});

if (!savedBudget) {

    const previousMonth = new Date(
        currentMonth.getFullYear(),
        currentMonth.getMonth(),
        0
    );

    const previousKey = "shmoney-budget-" +
        previousMonth.getFullYear() + "-" +
        (previousMonth.getMonth() + 1);

    const previousBudget = localStorage.getItem(previousKey);

    if (previousBudget) {
        const data = JSON.parse(previousBudget);

        document.getElementById("monthly-budget").value =
            data.monthlyBudget;

        document.getElementById("total-expenses").value = "0";

        formatInput(document.getElementById("monthly-budget"));

        document.getElementById("save-budget").click();
    }
}

function refreshBudgetDate() {
    const now = new Date();

    const activeKey = "shmoney-budget-" +
        now.getFullYear() + "-" +
        (now.getMonth() + 1);

    if (activeKey !== budgetKey) {
        location.reload();
        return;
    }

    calculateBudget();
}

window.addEventListener("focus", refreshBudgetDate);

document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
        refreshBudgetDate();
    }
});

if ("serviceWorker" in navigator) {

    window.addEventListener("load", function () {

        navigator.serviceWorker.register("./sw.js")
            .then(function (registration) {
                console.log("SHMONEY Service Worker registered.");
            })
            .catch(function (error) {
                console.error("Service Worker error:", error);
            });

    });
}