import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInAnonymously, onAuthStateChanged, signOut } from "firebase/auth";
import { getFirestore, collection, doc, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot, query, where, serverTimestamp } from "firebase/firestore";
import { firebaseConfig, ADMIN_UIDS } from "./firebase-config.js";

const $ = id => document.getElementById(id);
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
let currentUser = null, admin = false, events = [], members = [], orders = [], draftItems = [], unsubscribers = [];
let celebrationEvents = [];
let selectedCelebrationEventId = "";
let celebrationRegistrations = [];
let familyOrderSummaries = [];
const safe = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const say = (message, type="") => { const el=$("globalMessage"); el.textContent=message; el.className="notice"+(type?" "+type:""); };
const sayFamily = (message, type="") => { const el=$("familyMessage"); el.textContent=message; el.className="notice"+(type?" "+type:""); };

const isOpen = e => {
  if (!e || e.status !== "open") return false;
  if (!e.deadline) return true;

  const deadline = e.deadline?.toDate
    ? e.deadline.toDate().getTime()
    : new Date(e.deadline).getTime();

  return Number.isFinite(deadline) && deadline > Date.now();
};

const selectedEvent = () => events.find(e=>e.id===$("familyEvent").value);
const selectedAdminEvent = () => events.find(e=>e.id===$("adminEvent").value);
const activeMembers = () => members.filter(m=>m.active !== false);
function cleanup(){unsubscribers.forEach(fn=>fn());unsubscribers=[];}

async function syncOrderSummaries(orderList) {
  const summaryRef = collection(db, "lunchOrderSummaries");
  const snapshot = await getDocs(summaryRef);
  const batch = writeBatch(db);

  const currentIds = new Set(orderList.map(order => order.id));

  // 移除已不存在的訂單摘要
  snapshot.docs.forEach(summaryDoc => {
    if (!currentIds.has(summaryDoc.id)) {
      batch.delete(summaryDoc.ref);
    }
  });

  // 只寫入團員需要查看的資料
  orderList.forEach(order => {
    const items = (order.items || [])
      .filter(item => Number(item.qty || 0) > 0)
      .map(item => ({
        name: String(item.name || ""),
        price: Number(item.price || 0),
        qty: Number(item.qty || 0)
      }));

    const totalAmount = items.reduce(
      (sum, item) => sum + item.price * item.qty,
      0
    );

   batch.set(doc(db, "lunchOrderSummaries", order.id), {
  eventId: String(order.eventId || ""),
  eventName: String(order.eventName || ""),
  eventDate: String(order.eventDate || ""),
  memberName: String(order.memberName || ""),
  items,
  totalAmount,
  note: String(order.note || ""),
  updatedAt: serverTimestamp()
});
});

  if (snapshot.size > 0 || orderList.length > 0) {
    await batch.commit();
  }
}
function subscribeCollection(name, callback, queryRef=collection(db,name)) {
  const unsub=onSnapshot(queryRef, snap=>callback(snap.docs.map(d=>({id:d.id,...d.data()}))), err=>say(`讀取 ${name} 失敗：${err.message}`,"error"));
  unsubscribers.push(unsub);
}

function startListeners(){
  cleanup();

  subscribeCollection("lunchEvents", data=>{
    events=data.sort((a,b)=>(a.date||"").localeCompare(b.date||""));
    renderEventOptions();
    renderFamilyForm();
    renderSummary();
    renderFamilyOrderOverview();
  });
// 監聽慶功宴場次
subscribeCollection("celebrationEvents", data => {
  celebrationEvents = data.sort((a, b) =>
    (a.date || "").localeCompare(b.date || "")
  );

  renderCelebrationEventList();
  renderCelebrationReportEventOptions();
});
  // 監聽慶功宴報名資料
subscribeCollection("celebrationRegistrations", data => {
  celebrationRegistrations = data;
  renderCelebrationPublicMemberOrders();
  
  renderCelebrationReports();
  console.log("慶功宴報名資料：", celebrationRegistrations);

  if (selectedCelebrationEventId) {
    renderCelebrationOrderMenu();

    const memberId = $("celebrationMemberSelect").value;
    const parentMemberId = $("celebrationParentMemberSelect").value;

    if (memberId) {
      restoreCelebrationRegistration("member", memberId);
    }

    if (parentMemberId) {
      restoreCelebrationRegistration("parent", parentMemberId);
    }
  }
});
  subscribeCollection("lunchMembers", data=>{
    members=data.sort((a,b)=>(a.name||"").localeCompare(b.name||"","zh-Hant"));
    renderMemberOptions();
    renderCelebrationMemberOptions();
    renderMembersTable();
  });

  if(admin) {
    subscribeCollection("lunchOrders", data=>{
      orders=data;
        console.log("目前讀取到的訂單數量：", orders.length);
  console.log("目前讀取到的訂單資料：", orders);

      renderSummary();
      syncOrderSummaries(data).catch(err=>{
        say("同步團員訂單總覽失敗："+err.message,"error");
      });
    });
  } else if(currentUser) {
    subscribeCollection("lunchOrders", data => {
  orders = data;
  renderFamilyForm();
});
  }

  if(currentUser) {
    subscribeCollection("lunchOrderSummaries", data=>{
      familyOrderSummaries=data;
      renderFamilyOrderOverview();
    });
  }
}
// ================================
// 顯示慶功宴場次清單
// ================================

function renderCelebrationEventList() {
  const box = $("celebrationEventList");
  const select = $("celebrationMenuEvent");

  // 家長端：慶功宴場次下拉選單
  const publicSelect = $("celebrationEventSelect");
  const eventInfo = $("celebrationEventInfo");

  if (publicSelect) {
    const oldValue = selectedCelebrationEventId;

    const now = new Date();

    const openEvents = celebrationEvents.filter(event => {
      if (event.status !== "open") return false;

      const deadline = event.deadline?.toDate
        ? event.deadline.toDate()
        : event.deadline
          ? new Date(event.deadline)
          : null;

      return !deadline ||
        ( !isNaN(deadline.getTime()) && deadline > now );
    });

    publicSelect.innerHTML = openEvents.length
      ? '<option value="">請選擇慶功宴場次</option>' +
        openEvents.map(event =>
          `<option value="${safe(event.id)}">
            ${safe(event.date || "")}｜${safe(event.name)}
          </option>`
        ).join("")
      : '<option value="">目前沒有開放報名的慶功宴</option>';

    if (openEvents.some(event => event.id === oldValue)) {
      publicSelect.value = oldValue;
    } else {
      selectedCelebrationEventId = "";
      publicSelect.value = "";
    }

    const selectedEvent = openEvents.find(
      event => event.id === publicSelect.value
    );

    if (selectedEvent && eventInfo) {
      const deadline = selectedEvent.deadline?.toDate
        ? selectedEvent.deadline.toDate()
        : selectedEvent.deadline
          ? new Date(selectedEvent.deadline)
          : null;

      eventInfo.textContent =
        `場次：${selectedEvent.name}｜` +
        `日期：${selectedEvent.date || ""}｜` +
        `地點：${selectedEvent.location || "尚未設定"}｜` +
        `截止：${
          deadline && !isNaN(deadline.getTime())
            ? deadline.toLocaleString("zh-TW")
            : "未設定"
        }`;

      eventInfo.classList.remove("hidden");
    } else if (eventInfo) {
      eventInfo.textContent = "";
      eventInfo.classList.add("hidden");
    }
  }


  // 更新慶功宴場次清單
  if (box) {
    if (!celebrationEvents.length) {
      box.innerHTML =
        '<p class="empty">目前尚無慶功宴場次。</p>';
    } else {
      box.innerHTML = celebrationEvents.map(event => `
        <div class="menu-item">
          <div>
            <div class="menu-name">${safe(event.name)}</div>
            <div class="menu-price">
              日期：${safe(event.date || "")}
              ｜地點：${safe(event.location || "")}
            </div>
            <div class="menu-price">
              狀態：${event.status === "open" ? "開放報名" : "已關閉"}
            </div>
          </div>

          <div>
           <div class="actions">
  ${
    event.status === "open"
      ? `<button
          type="button"
          class="button secondary"
          data-edit-celebration="${safe(event.id)}"
        >修改場次</button>`
      : '<span class="small-muted">已關閉</span>'
  }

  <button
    type="button"
    class="button danger"
    data-delete-celebration="${safe(event.id)}"
  >刪除場次</button>
</div>
          </div>
        </div>
      `).join("");
    }

    // 修改場次按鈕
    box.querySelectorAll("[data-edit-celebration]").forEach(button => {
      button.onclick = () => {
        const event = celebrationEvents.find(
          item => item.id === button.dataset.editCelebration
        );

        if (!event || event.status !== "open") return;

        $("celebrationEventId").value = event.id;
        $("celebrationName").value = event.name || "";
        $("celebrationDate").value = event.date || "";
        $("celebrationLocation").value = event.location || "";

        // Firestore Timestamp 轉換為 datetime-local 格式
        const deadlineDate = event.deadline?.toDate
          ? event.deadline.toDate()
          : event.deadline
            ? new Date(event.deadline)
            : null;

        if (deadlineDate && !isNaN(deadlineDate.getTime())) {
          const local = new Date(
            deadlineDate.getTime() -
            deadlineDate.getTimezoneOffset() * 60000
          );

          $("celebrationDeadline").value =
            local.toISOString().slice(0, 16);
        }
$("celebrationEventId").value = event.id;
        $("saveCelebrationEventButton").textContent = "儲存場次修改";

        $("celebrationAdminMessage").textContent =
          "目前正在修改慶功宴場次。";

        $("celebrationAdminMessage").classList.remove("hidden");

        $("celebrationName").focus();
      };
    });
        // 刪除慶功宴場次
    box.querySelectorAll("[data-delete-celebration]").forEach(button => {
      button.onclick = async () => {

        if (!admin) {
          alert("只有管理者可以刪除場次。");
          return;
        }

        const eventId = button.dataset.deleteCelebration;

        const event = celebrationEvents.find(
          item => item.id === eventId
        );

        if (!event) {
          alert("找不到這個慶功宴場次。");
          return;
        }

        const confirmed = confirm(
          `確定要刪除「${event.name}」嗎？\n\n` +
          "此操作會一併刪除該場次的報名資料。\n" +
          "刪除後無法復原！"
        );

        if (!confirmed) return;

        button.disabled = true;

        try {

        // 刪除慶功宴場次
          await deleteDoc(
            doc(db, "celebrationEvents", eventId)
          );

          // 如果目前正在修改這個場次，清除表單
          if ($("celebrationEventId").value === eventId) {
            $("celebrationEventId").value = "";
            $("celebrationName").value = "";
            $("celebrationDate").value = "";
            $("celebrationLocation").value = "";
            $("celebrationDeadline").value = "";

            $("saveCelebrationEventButton").textContent =
              "建立慶功宴";
          }

          alert("慶功宴場次已刪除！");

        } catch (error) {
          console.error("刪除慶功宴失敗：", error);
          alert("刪除失敗：" + error.message);
          button.disabled = false;
        }
      };
    });
  }

  // 更新菜單設定的場次選單
  if (select) {
    const oldValue = select.value;

    select.innerHTML =
      '<option value="">請選擇慶功宴</option>' +
      celebrationEvents.map(event => `
        <option value="${safe(event.id)}">
          ${safe(event.date || "")}｜${safe(event.name)}
        </option>
      `).join("");

    if (celebrationEvents.some(event => event.id === oldValue)) {
      select.value = oldValue;
    }
    if (celebrationEvents.some(event => event.id === oldValue)) {
      select.value = oldValue;
    }
  }
  // 更新複製分類的來源場次選單
  const copySelect = $("celebrationCopyCategoryEvent");

  if (copySelect) {
    const currentEventId = $("celebrationMenuEvent").value;
    const oldCopyValue = copySelect.value;

    const sourceEvents = celebrationEvents.filter(
      event => event.id !== currentEventId
    );

    copySelect.innerHTML =
      '<option value="">請選擇來源場次</option>' +
      sourceEvents.map(event => `
        <option value="${safe(event.id)}">
          ${safe(event.date || "")}｜${safe(event.name)}
        </option>
      `).join("");

    if (sourceEvents.some(event => event.id === oldCopyValue)) {
      copySelect.value = oldCopyValue;
    }
  }

}

function renderCelebrationReportEventOptions() {
  const select = $("celebrationReportEvent");
  if (!select) return;

  const oldValue = select.value;

  select.innerHTML =
    '<option value="">請選擇慶功宴場次</option>' +
    celebrationEvents.map(event => `
      <option value="${safe(event.id)}">
        ${safe(event.date || "")}｜${safe(event.name)}
      </option>
    `).join("");

  if (celebrationEvents.some(event => event.id === oldValue)) {
    select.value = oldValue;
  }
}

function renderCelebrationReports() {
  const eventId = $("celebrationReportEvent")?.value || "";

  const memberBox = $("celebrationMemberReport");
  const parentBox = $("celebrationParentReport");

  if (!memberBox || !parentBox) return;

  if (!eventId) {
    memberBox.innerHTML =
      '<p class="helper">請先選擇慶功宴場次。</p>';

    parentBox.innerHTML =
      '<p class="helper">請先選擇慶功宴場次。</p>';

    return;
  }

  const members = activeMembers();

  const students = members.filter(member =>
    member.role !== "teacher" &&
    !String(member.name || "").includes("老師")
  );

  const teachers = members.filter(member =>
    member.role === "teacher" ||
    String(member.name || "").includes("老師")
  );

  const registrations = celebrationRegistrations.filter(item =>
    item.eventId === eventId
  );

  const memberRegistrations = registrations.filter(item =>
    item.type === "member"
  );

  const parentRegistrations = registrations.filter(item =>
    item.type === "parent"
  );

  const memberRegistrationMap = new Map(
    memberRegistrations.map(item => [item.memberId, item])
  );

  const parentRegistrationMap = new Map(
    parentRegistrations.map(item => [item.memberId, item])
  );

  function renderItemStatistics(list) {
    const itemMap = new Map();

    let total = 0;

    list.forEach(registration => {
      total += Number(registration.total || 0);

      (registration.items || []).forEach(item => {
        const key = item.itemId || item.name;

        if (!itemMap.has(key)) {
          itemMap.set(key, {
            name: item.name,
            unit: item.unit || "份",
            qty: 0,
            subtotal: 0
          });
        }

        const current = itemMap.get(key);
        current.qty += Number(item.qty || 0);
        current.subtotal += Number(item.subtotal || 0);
      });
    });

    const rows = [...itemMap.values()].map(item => `
      <tr>
        <td>${safe(item.name)}</td>
        <td>${safe(item.unit)}</td>
        <td>${item.qty}</td>
        <td>$${item.subtotal.toLocaleString("zh-TW")}</td>
      </tr>
    `).join("");

    return {
      total,
      rows: rows || '<tr><td colspan="4">尚無訂餐資料</td></tr>'
    };
  }

  
function renderMemberList(list) {
  return list.map(member => {
    const registration = memberRegistrationMap.get(member.id);

    return `
      <tr>
        <td>
          ${registration && admin
            ? `<input
                type="checkbox"
                class="celebration-delete-checkbox"
                data-registration-id="${safe(registration.id)}"
                aria-label="選取${safe(member.name)}的報名資料"
              >`
            : ""
          }
        </td>
        <td>${safe(member.name)}</td>
        <td>${registration ? "已報名" : "尚未報名"}</td>
        <td>${registration
          ? (registration.items || []).map(item =>
              `${safe(item.name)} × ${Number(item.qty || 0)}`
            ).join("、")
          : "—"
        }</td>
        <td>$${Number(registration?.total || 0).toLocaleString("zh-TW")}</td>
      </tr>
    `;
  }).join("");
}


  const memberStats = renderItemStatistics(memberRegistrations);
  const parentStats = renderItemStatistics(parentRegistrations);

  const registeredMemberCount = memberRegistrations.length;
  const registeredParentCount = parentRegistrations.length;

  const unregisteredStudents = students.filter(member =>
    !memberRegistrationMap.has(member.id)
  );

  const unregisteredTeachers = teachers.filter(member =>
    !memberRegistrationMap.has(member.id)
  );

  const unregisteredParents = students.filter(member =>
    !parentRegistrationMap.has(member.id)
  );

  memberBox.innerHTML = `
<details class="celebration-report-details">
  <summary>
    學生／老師報名明細
    （學生 ${students.length} 人、老師 ${teachers.length} 人）
  </summary>

  ${admin ? `
    <div class="celebration-delete-toolbar">
      <label>
        <input
          type="checkbox"
          id="selectAllCelebrationRegistrations"
        >
        全選已報名資料
      </label>

      <span id="selectedCelebrationRegistrationCount">
        已選 0 筆
      </span>

      <button
        type="button"
        class="button danger"
        id="deleteSelectedCelebrationRegistrationsButton"
      >
        刪除選取訂單
      </button>
    </div>
  ` : ""}
  <p>學生：${students.length} 人，已報名 ${students.length - unregisteredStudents.length} 人，未報名 ${unregisteredStudents.length} 人</p>
  <p>老師：${teachers.length} 人，已報名 ${teachers.length - unregisteredTeachers.length} 人，未報名 ${unregisteredTeachers.length} 人</p>

  <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>選取</th>
            <th>姓名</th>
            <th>報名狀態</th>
            <th>訂購餐點</th>
            <th>金額</th>
          </tr>
        </thead>
        <tbody>
          ${renderMemberList([...students, ...teachers])}
        </tbody>
      </table>
    </div>
</details>

<details class="celebration-report-details">
  <summary>學生／老師餐點統計</summary>
  <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>餐點</th>
            <th>單位</th>
            <th>數量</th>
            <th>小計</th>
          </tr>
        </thead>
        <tbody>${memberStats.rows}</tbody>
      </table>
        </div>

    <p><strong>學生／老師訂餐總金額：$${memberStats.total.toLocaleString("zh-TW")}</strong></p>
</details>
  `;

parentBox.innerHTML = `
<details class="celebration-report-details">
  <summary>家長報名明細（已報名 ${registeredParentCount} 筆）</summary>

  ${admin ? `
    <div class="celebration-delete-toolbar">
      <label>
        <input
          type="checkbox"
          id="selectAllCelebrationParents"
        >
        全選已報名家長
      </label>

      <span id="selectedCelebrationParentCount">
        已選 0 筆
      </span>

      <button
        type="button"
        class="button danger"
        id="deleteSelectedCelebrationParentsButton"
      >
        刪除選取訂單
      </button>
    </div>
  ` : ""}

  <p>已填寫家長報名：${registeredParentCount} 筆</p>
  <p>尚未填寫家長報名：${unregisteredParents.length} 筆（請確認是否有家長出席）</p>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>選取</th>
          <th>關聯學生</th>
          <th>成人數</th>
          <th>兒童數</th>
          <th>餐點</th>
          <th>金額</th>
        </tr>
      </thead>
      <tbody>
        ${students.map(member => {
          const registration = parentRegistrationMap.get(member.id);

          return `
            <tr>
              <td>
                ${registration && admin
                  ? `<input
                      type="checkbox"
                      class="celebration-parent-delete-checkbox"
                      data-registration-id="${safe(registration.id)}"
                      aria-label="選取${safe(member.name)}的家長報名"
                    >`
                  : ""
                }
              </td>
              <td>${safe(member.name)}</td>
              <td>${registration ? Number(registration.adultCount || 0) : "—"}</td>
              <td>${registration ? Number(registration.childCount || 0) : "—"}</td>
              <td>${registration
                ? (registration.items || []).map(item =>
                    `${safe(item.name)} × ${Number(item.qty || 0)}`
                  ).join("、")
                : "尚未填寫"
              }</td>
              <td>$${Number(registration?.total || 0).toLocaleString("zh-TW")}</td>
            </tr>
          `;
        }).join("")}
      </tbody>
    </table>
  </div>
</details>

<details class="celebration-report-details">
  <summary>家長餐點統計</summary>
  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>餐點</th>
          <th>單位</th>
          <th>數量</th>
          <th>小計</th>
        </tr>
      </thead>
      <tbody>${parentStats.rows}</tbody>
    </table>
  </div>

  <p><strong>家長訂餐總金額：$${parentStats.total.toLocaleString("zh-TW")}</strong></p>
</details>
`;
// 批次刪除：全選及已選筆數
const selectAllCheckbox =
  $("selectAllCelebrationRegistrations");

const deleteCheckboxes = [
  ...memberBox.querySelectorAll(
    ".celebration-delete-checkbox"
  )
];

const selectedCount =
  $("selectedCelebrationRegistrationCount");

const deleteSelectedButton =
  $("deleteSelectedCelebrationRegistrationsButton");

function updateSelectedRegistrationCount() {
  const checkedCount = deleteCheckboxes.filter(
    checkbox => checkbox.checked
  ).length;

  if (selectedCount) {
    selectedCount.textContent = `已選 ${checkedCount} 筆`;
  }

  if (selectAllCheckbox) {
    selectAllCheckbox.checked =
      deleteCheckboxes.length > 0 &&
      checkedCount === deleteCheckboxes.length;

    selectAllCheckbox.indeterminate =
      checkedCount > 0 &&
      checkedCount < deleteCheckboxes.length;
  }
}

// 個別勾選：只更新已選筆數
deleteCheckboxes.forEach(checkbox => {
  checkbox.addEventListener("change", () => {
    updateSelectedRegistrationCount();
  });
});

// 全選／取消全選
if (selectAllCheckbox) {
  selectAllCheckbox.addEventListener("change", () => {
    deleteCheckboxes.forEach(checkbox => {
      checkbox.checked = selectAllCheckbox.checked;
    });

    updateSelectedRegistrationCount();
  });
}

// 批次刪除：管理員刪除選取的學生／老師報名
if (deleteSelectedButton && admin) {
  deleteSelectedButton.addEventListener("click", async () => {
    const selectedIds = deleteCheckboxes
      .filter(checkbox => checkbox.checked)
      .map(checkbox => checkbox.dataset.registrationId);

    if (!selectedIds.length) {
      alert("請先勾選要刪除的報名資料。");
      return;
    }

    const targets = celebrationRegistrations.filter(item =>
      selectedIds.includes(item.id) &&
      item.eventId === eventId &&
      item.type === "member"
    );

    if (targets.length !== selectedIds.length) {
      alert("部分報名資料已不存在或不屬於目前場次，請重新整理報表。");
      renderCelebrationReports();
      return;
    }

    if (!confirm(
      `確定要刪除目前選取的 ${targets.length} 筆學生／老師報名資料嗎？\n\n刪除後無法復原。`
    )) {
      return;
    }

    deleteSelectedButton.disabled = true;

    try {
      await Promise.all(
        targets.map(registration =>
          deleteDoc(
            doc(db, "celebrationRegistrations", registration.id)
          )
        )
      );

      alert(`已成功刪除 ${targets.length} 筆報名資料。`);

    } catch (error) {
      console.error("批次刪除報名失敗：", error);
      alert("批次刪除失敗：" + error.message);

    } finally {
      deleteSelectedButton.disabled = false;
    }
  });
}
// 家長報名：全選及已選筆數
const selectAllParentCheckbox =
  $("selectAllCelebrationParents");

const parentDeleteCheckboxes = [
  ...parentBox.querySelectorAll(
    ".celebration-parent-delete-checkbox"
  )
];

const selectedParentCount =
  $("selectedCelebrationParentCount");

const deleteSelectedParentsButton =
  $("deleteSelectedCelebrationParentsButton");

function updateSelectedParentCount() {
  const checkedCount = parentDeleteCheckboxes.filter(
    checkbox => checkbox.checked
  ).length;

  if (selectedParentCount) {
    selectedParentCount.textContent = `已選 ${checkedCount} 筆`;
  }

  if (selectAllParentCheckbox) {
    selectAllParentCheckbox.checked =
      parentDeleteCheckboxes.length > 0 &&
      checkedCount === parentDeleteCheckboxes.length;

    selectAllParentCheckbox.indeterminate =
      checkedCount > 0 &&
      checkedCount < parentDeleteCheckboxes.length;
  }
}

// 個別勾選
parentDeleteCheckboxes.forEach(checkbox => {
  checkbox.addEventListener("change", () => {
    updateSelectedParentCount();
  });
});

// 全選／取消全選
if (selectAllParentCheckbox) {
  selectAllParentCheckbox.addEventListener("change", () => {
    parentDeleteCheckboxes.forEach(checkbox => {
      checkbox.checked = selectAllParentCheckbox.checked;
    });

    updateSelectedParentCount();
  });
}

// 批次刪除家長報名
if (deleteSelectedParentsButton && admin) {
  deleteSelectedParentsButton.addEventListener("click", async () => {
    const selectedIds = parentDeleteCheckboxes
      .filter(checkbox => checkbox.checked)
      .map(checkbox => checkbox.dataset.registrationId);

    if (!selectedIds.length) {
      alert("請先勾選要刪除的家長訂單。");
      return;
    }

    const targets = celebrationRegistrations.filter(item =>
      selectedIds.includes(item.id) &&
      item.eventId === eventId &&
      item.type === "parent"
    );

    if (targets.length !== selectedIds.length) {
      alert("部分家長訂單已不存在或不屬於目前場次，請重新整理報表。");
      renderCelebrationReports();
      return;
    }

    if (!confirm(
      `確定要刪除目前選取的 ${targets.length} 筆家長報名資料嗎？\n\n刪除後無法復原。`
    )) {
      return;
    }

    deleteSelectedParentsButton.disabled = true;

    try {
      await Promise.all(
        targets.map(registration =>
          deleteDoc(
            doc(db, "celebrationRegistrations", registration.id)
          )
        )
      );

      alert(`已成功刪除 ${targets.length} 筆家長報名資料。`);

    } catch (error) {
      console.error("批次刪除家長報名失敗：", error);
      alert("批次刪除失敗：" + error.message);

    } finally {
      deleteSelectedParentsButton.disabled = false;
    }
  });
}

updateSelectedParentCount();
updateSelectedRegistrationCount();
}  
// 慶功宴報表：切換場次
$("celebrationReportEvent").addEventListener("change", () => {
  renderCelebrationReports();
});
// 慶功宴：選擇報名場次
$("celebrationEventSelect").addEventListener("change", () => {
  const eventId = $("celebrationEventSelect").value;

  selectedCelebrationEventId = eventId;

  const event = celebrationEvents.find(
    item => item.id === eventId
  );

if (!event || !isOpen(event)) {
  selectedCelebrationEventId = "";
  renderCelebrationOrderMenu();
  renderCelebrationPublicMemberOrders();
  return;
}

renderCelebrationOrderMenu();
renderCelebrationPublicMemberOrders();
});
// 慶功宴：選擇學生或老師
$("celebrationMemberSelect").addEventListener("change", () => {
  const memberId = $("celebrationMemberSelect").value;

  renderCelebrationOrderMenu();

  if (memberId) {
    restoreCelebrationRegistration("member", memberId);
  }
});


  
// 慶功宴：送出或更新學生／老師報名
$("submitCelebrationMemberButton").addEventListener("click", async () => {
  const button = $("submitCelebrationMemberButton");
  const message = $("celebrationMemberMessage");

  const eventId = selectedCelebrationEventId;
  const memberId = $("celebrationMemberSelect").value;

  const event = celebrationEvents.find(
    item => item.id === eventId
  );

  if (!currentUser) {
    alert("請先登入後再報名。");
    return;
  }

  if (!event || !isOpen(event)) {
    alert("此慶功宴目前已停止報名。");
    return;
  }

  if (!memberId) {
    alert("請先選擇學生或老師。");
    return;
  }

  const member = activeMembers().find(
    item => item.id === memberId
  );

  if (!member) {
    alert("找不到這位學生或老師。");
    return;
  }

  const items = getCelebrationSelectedItems("member", event);

  if (!items.length) {
    alert("請至少選擇一項餐點。");
    return;
  }

  const total = getCelebrationTotal(items);

  const registrationId =
    `${eventId}_member_${memberId}`;

  const oldRegistration = celebrationRegistrations.find(
    item => item.id === registrationId
  );

  button.disabled = true;

  try {
    await setDoc(
      doc(db, "celebrationRegistrations", registrationId),
      {
        eventId,
        eventName: event.name,
        eventDate: event.date || "",
        memberId,
        memberName: member.name,
        type: "member",
        items,
        total,
        createdAt: oldRegistration?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedByUid: currentUser.uid
      }
    );

    message.textContent =
      "學生／老師報名已成功儲存！";

    message.classList.remove("hidden");

    button.textContent = "更新";

  } catch (error) {
    console.error("學生／老師報名失敗：", error);
    alert("報名儲存失敗：" + error.message);

  } finally {
    button.disabled = false;
  }
});

// 慶功宴：送出或更新家長報名
$("submitCelebrationParentButton").addEventListener("click", async () => {
  const button = $("submitCelebrationParentButton");
  const message = $("celebrationParentMessage");

  const eventId = selectedCelebrationEventId;
  const memberId = $("celebrationParentMemberSelect").value;
  const adultCount = Number($("celebrationAdultCount").value);
  const childCount = Number($("celebrationChildCount").value);
  const childCutlery = $("celebrationChildCutlery").value;
  const event = celebrationEvents.find(
    item => item.id === eventId
  );

  if (!currentUser) {
    alert("請先登入後再報名。");
    return;
  }

  if (!event || !isOpen(event)) {
    alert("此慶功宴目前已停止報名。");
    return;
  }

  if (!memberId) {
    alert("請先選擇關聯學生。");
    return;
  }

  const member = activeMembers().find(
    item => item.id === memberId
  );

  if (!member) {
    alert("找不到關聯學生。");
    return;
  }

  const items = getCelebrationSelectedItems("parent", event);

  if (!items.length) {
    alert("請至少選擇一項餐點。");
    return;
  }

  const total = getCelebrationTotal(items);

  const registrationId =
    `${eventId}_parent_${memberId}`;

  const oldRegistration = celebrationRegistrations.find(
    item => item.id === registrationId
  );

  button.disabled = true;

  try {
    await setDoc(
      doc(db, "celebrationRegistrations", registrationId),
      {
        eventId,
        eventName: event.name,
        eventDate: event.date || "",
        memberId,
        memberName: member.name,
        type: "parent",
        adultCount,
        childCount,
        childCutlery,
        items,
        total,
        createdAt: oldRegistration?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
        updatedByUid: currentUser.uid
      }
    );

    message.textContent = "家長報名已成功儲存！";
    message.classList.remove("hidden");

    button.textContent = "更新";

  } catch (error) {
    console.error("家長報名失敗：", error);
    alert("家長報名儲存失敗：" + error.message);

  } finally {
    button.disabled = false;
  }
});
// 慶功宴：選擇關聯學生
$("celebrationParentMemberSelect").addEventListener("change", () => {
  const memberId = $("celebrationParentMemberSelect").value;

  renderCelebrationOrderMenu();

  if (memberId) {
    restoreCelebrationRegistration("parent", memberId);
  }
});

function renderEventOptions() {
  const familySelect = $("familyEvent");
  const adminSelect = $("adminEvent");

  const oldFamily = familySelect.value;
  const oldAdmin = adminSelect.value;

  const openEvents = events.filter(isOpen);

  // 更新家長場次選單
  familySelect.innerHTML = openEvents.length
    ? openEvents.map(e =>
        `<option value="${safe(e.id)}">${safe(e.date)}｜${safe(e.name)}｜${safe(e.restaurant || "餐廳未填")}</option>`
      ).join("")
    : '<option value="">目前沒有開放訂餐的場次</option>';

  if (openEvents.some(e => e.id === oldFamily)) {
    familySelect.value = oldFamily;
  }

  // 更新管理者場次選單
  adminSelect.innerHTML = events.length
    ? events.map(e =>
        `<option value="${safe(e.id)}">${safe(e.date)}｜${safe(e.name)}${e.status !== "open" ? "（已關閉）" : ""}</option>`
      ).join("")
    : '<option value="">尚無場次</option>';

  if (events.some(e => e.id === oldAdmin)) {
    adminSelect.value = oldAdmin;
  }
}
function getSurnameStroke(name) {
  const surname = String(name || "").trim().charAt(0);

  const strokes = {
    "孔": 4,
    "石": 5,
    "江": 6,
    "吳": 7,
    "林": 8,
    "卓": 8,
    "洪": 9,
    "徐": 10,
    "凃": 10,
    "張": 11,
    "薛": 16,
    "黃": 12,
    "詹": 13,
    "歐": 15,
    "劉": 15,
    "陳": 16,
    "賴": 16,
    "鄭": 19,
    "顏": 18,
    "宜": 6
  };

  return strokes[surname] ?? 999;
}


function renderMemberOptions() {
  const select = $("familyMember");
  if (!select) return;

  const old = select.value;

  const isTeacher = member =>
    String(member.name || "").includes("老師");


  const sortedMembers = [...activeMembers()].sort((a, b) => {
    const teacherA =
      a.role === "teacher" || isTeacher(a);
    const teacherB =
      b.role === "teacher" || isTeacher(b);

    // 學生永遠排在老師之前
    if (teacherA !== teacherB) {
      return teacherA ? 1 : -1;
    }

    // 同一類別依管理員儲存的順序排列
    const orderA = Number(a.sortOrder ?? 999999);
    const orderB = Number(b.sortOrder ?? 999999);

    if (orderA !== orderB) {
      return orderA - orderB;
    }

    // 尚未設定順序或順序相同時，依姓名文字排序
    return (a.name || "").localeCompare(
      b.name || "",
      "zh-Hant-TW-u-co-stroke"
    );
  });


  select.innerHTML =
    '<option value="">請選擇團員</option>' +
    sortedMembers.map(member =>
      `<option value="${safe(member.id)}">${safe(member.name)}</option>`
    ).join("");

  if (sortedMembers.some(member => member.id === old)) {
    select.value = old;
  }

  renderFamilyForm();
}

function renderCelebrationMemberOptions() {
  const memberSelect = $("celebrationMemberSelect");
  const parentSelect = $("celebrationParentMemberSelect");

  const sortedMembers = [...activeMembers()].sort((a, b) => {
    const teacherA =
      a.role === "teacher" ||
      String(a.name || "").includes("老師");

    const teacherB =
      b.role === "teacher" ||
      String(b.name || "").includes("老師");

    if (teacherA !== teacherB) {
      return teacherA ? 1 : -1;
    }

    const orderA = Number(a.sortOrder ?? 999999);
    const orderB = Number(b.sortOrder ?? 999999);

    if (orderA !== orderB) {
      return orderA - orderB;
    }

    return (a.name || "").localeCompare(
      b.name || "",
      "zh-Hant-TW-u-co-stroke"
    );
  });

  const options = sortedMembers.map(member =>
    `<option value="${safe(member.id)}">${safe(member.name)}</option>`
  ).join("");

  if (memberSelect) {
    memberSelect.innerHTML =
      '<option value="">請選擇學生或老師</option>' +
      options;
  }

  if (parentSelect) {
    const students = sortedMembers.filter(member =>
      member.role !== "teacher" &&
      !String(member.name || "").includes("老師")
    );

    parentSelect.innerHTML =
  '<option value="">請選擇關聯學生</option>' +
  students.map(member =>
    `<option value="${safe(member.id)}">${safe(member.name)}（家長）</option>`
  ).join("");
  }
}

function ownOrder(eventId, memberId) {
  return orders.find(o =>
    o.eventId === eventId &&
    o.memberId === memberId
  );
}

function renderFamilyForm(){
  const e = selectedEvent(), memberId = $("familyMember").value;
  renderFamilyOrderOverview();

  $("eventInfo").textContent = e
    ? `${e.restaurant || "餐廳未設定"}｜${e.date || ""}｜${isOpen(e) ? "開放訂餐" : "已截止或關閉"}`
    : "";

  const box = $("familyMenu");

  if(!e){
    box.innerHTML = '<p class="empty">目前沒有開放訂餐的場次。</p>';
    $("submitOrder").disabled = true;
    return;
  }

  if(!e.items?.length){
    box.innerHTML = '<p class="empty">管理者尚未建立菜單。</p>';
    $("submitOrder").disabled = true;
    return;
  }

  const existing = ownOrder(e.id, memberId);
  
 
  box.innerHTML = e.items.map(it => {
    const prev = existing?.items?.find(x => x.itemId === it.id);
    const unit = it.unit === "顆" ? "顆" : "份";
    const flavors = Array.isArray(it.flavors) ? it.flavors : [];

    const qtyHtml = unit === "顆"
      ? `<input id="qty-${safe(it.id)}" data-qty="${safe(it.id)}" type="number" min="0" step="1" value="${Number(prev?.qty || 0)}" placeholder="輸入顆數" ${!isOpen(e) ? "disabled" : ""} style="width:100px">`
      : `<select id="qty-${safe(it.id)}" data-qty="${safe(it.id)}" ${!isOpen(e) ? "disabled" : ""}>
          ${Array.from({length:11}, (_, n) => `<option value="${n}" ${Number(prev?.qty || 0) === n ? "selected" : ""}>${n} 份</option>`).join("")}
        </select>`;

    return `<div class="menu-item">
      <div>
        <div class="menu-name">${safe(it.name)}</div>
        <div class="menu-price">每${unit} NT$${Number(it.price || 0)}</div>
      </div>
      <div>
        <label class="small-muted" for="qty-${safe(it.id)}">${unit === "顆" ? "顆數" : "份數"}</label>
        ${qtyHtml}
        <div class="menu-price" data-total="${safe(it.id)}">小計 NT$${Number(it.price || 0) * Number(prev?.qty || 0)}</div>
      </div>
    </div>`;
  }).join("");

  box.querySelectorAll("[data-qty]").forEach(el => {
    el.addEventListener("input", () => {
      const it = e.items.find(x => x.id === el.dataset.qty);
      const qty = Math.max(0, Math.floor(Number(el.value || 0)));
      const total = box.querySelector(`[data-total="${el.dataset.qty}"]`);
      if(total) total.textContent = `小計 NT$${Number(it?.price || 0) * qty}`;
    });
  });

  $("familyNote").value = existing?.note || "";
  $("submitOrder").disabled = !isOpen(e);
  $("submitOrder").textContent = existing ? "更新我的訂單" : "送出訂單";
}



function renderFamilyOrderOverview() {
  const box = document.getElementById("familyOrderOverview");
  if (!box) return;

  const event = selectedEvent();

  if (!event) {
    box.innerHTML = '<p class="helper">請先選擇訂餐場次。</p>';
    return;
  }

  // 取得目前場次的訂單
  const summaries = familyOrderSummaries
    .filter(order => order.eventId === event.id)
    .sort((a, b) =>
      (a.memberName || "").localeCompare(
        b.memberName || "",
        "zh-Hant"
      )
    );

  // 取得啟用中的團員名單
  const activeList = activeMembers().sort((a, b) => {
  const roleA =
    a.role === "teacher" || String(a.name || "").includes("老師")
      ? 1 : 0;

  const roleB =
    b.role === "teacher" || String(b.name || "").includes("老師")
      ? 1 : 0;

  if (roleA !== roleB) return roleA - roleB;

  const orderA = Number(a.sortOrder ?? 999999);
  const orderB = Number(b.sortOrder ?? 999999);

  if (orderA !== orderB) return orderA - orderB;

  return (a.name || "").localeCompare(
    b.name || "",
    "zh-Hant-TW-u-co-stroke"
  );
});

  // 已訂餐的姓名
  const orderedNames = new Set(
    summaries.map(order => order.memberName)
  );

  // 尚未訂餐的團員
  const notOrdered = activeList.filter(
    member => !orderedNames.has(member.name)
  );

  box.innerHTML = `
    <h3>已完成訂餐（${summaries.length} 位）</h3>

    ${
      summaries.length
        ? `<div class="family-overview-list">
            ${summaries.map(order => {
              const items = (order.items || [])
                .filter(item => Number(item.qty || 0) > 0);

              const itemText = items.length
                ? items.map(item => {
                    const unit = item.unit || (
                      (item.name || "").includes("水餃")
                        ? "顆" : "份"
                    );
                    return `${safe(item.name)} × ${Number(item.qty)} ${unit}`;
                  }).join("、")
                : "尚未選擇餐點";

              const total = Number(order.totalAmount || 0);

              return `
                <div class="menu-item family-overview-item">
                  <div>
                    <div class="menu-name">
                      ${safe(order.memberName || "未提供姓名")}
                    </div>
                    <div class="small-muted">${itemText}</div>
                    <div class="small-muted">
                      備註：${safe(order.note || "無")}
                    </div>
                  </div>
                  <div class="menu-price">
                    NT$${total.toLocaleString("zh-TW")}
                  </div>
                </div>
              `;
            }).join("")}
          </div>`
        : '<p class="helper">目前還沒有人訂餐。</p>'
    }

    <p class="helper">共 ${summaries.length} 位已訂餐</p>

    <hr>

    <h3 style="color: #dc2626;">
  尚未訂餐（${notOrdered.length} 位）
</h3>

    
${notOrdered.length
    ? `<div class="family-overview-list">
        ${notOrdered.map(member => `
          <span class="not-ordered-name">
            ${safe(member.name)}
          </span>
        `).join("、")}
      </div>`
    : '<p class="helper">太好了！所有團員都已完成訂餐。</p>'
}
  `;
}

function renderMembersTable() {
  if (!admin) return;

  const sortedMembers = [...members].sort((a, b) => {
    const roleA =
  a.role === "teacher" || String(a.name || "").includes("老師")
    ? 1 : 0;

const roleB =
  b.role === "teacher" || String(b.name || "").includes("老師")
    ? 1 : 0;

    if (roleA !== roleB) return roleA - roleB;

    const orderA = Number(a.sortOrder ?? 999999);
    const orderB = Number(b.sortOrder ?? 999999);

    if (orderA !== orderB) return orderA - orderB;

    return (a.name || "").localeCompare(
      b.name || "",
      "zh-Hant-TW-u-co-stroke"
    );
  });

  $("membersTable").innerHTML = `
    <p class="helper">
      啟用團員 ${activeMembers().length} 位。
      老師會排在團員之後；可使用上下按鈕調整順序。
    </p>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>姓名</th>
            <th>身分</th>
            <th>狀態</th>
            <th>排序</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${sortedMembers.map((m, index) => `
            <tr>
              <td>${safe(m.name)}</td>
              <td>${m.role === "teacher" ? "老師" : "團員"}</td>
              <td>${m.active === false ? "已停用" : "啟用"}</td>
              <td>
                <button class="button secondary"
                  data-member-up="${safe(m.id)}"
                  ${index === 0 ? "disabled" : ""}>上移</button>
                <button class="button secondary"
                  data-member-down="${safe(m.id)}"
                  ${index === sortedMembers.length - 1 ? "disabled" : ""}>下移</button>
              </td>
              
<td>
  <button class="button secondary"
    data-toggle-member="${safe(m.id)}">
    ${m.active === false ? "重新啟用" : "停用"}
  </button>
  <button class="button secondary"
    data-toggle-role="${safe(m.id)}">
    ${m.role === "teacher" ? "改為團員" : "設為老師"}
  </button>
  <button class="button danger"
    data-delete-member="${safe(m.id)}">
    強制刪除
  </button>
</td>

            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;

  document.querySelectorAll("[data-toggle-member]").forEach(button => {
    button.onclick = async () => {
      const member = members.find(
        item => item.id === button.dataset.toggleMember
      );
      if (!member) return;

      try {
        await updateDoc(doc(db, "lunchMembers", member.id), {
          active: member.active === false,
          updatedAt: serverTimestamp()
        });
      } catch (error) {
        alert("更新失敗：" + error.message);
      }
    };
  });

 
  document.querySelectorAll("[data-toggle-role]").forEach(button => {
    button.onclick = async () => {
      const member = members.find(
        item => item.id === button.dataset.toggleRole
      );
      if (!member) return;

      const newRole = member.role === "teacher"
        ? "member"
        : "teacher";

      try {
        await updateDoc(doc(db, "lunchMembers", member.id), {
          role: newRole,
          updatedAt: serverTimestamp()
        });
      } catch (error) {
        alert("身分更新失敗：" + error.message);
      }
    };
  });


  document.querySelectorAll("[data-delete-member]").forEach(button => {
    button.onclick = async () => {
      if (!admin || !currentUser || currentUser.isAnonymous) {
        alert("請先使用已授權的管理者帳號登入。");
        return;
      }

      const memberId = button.dataset.deleteMember;
      const member = members.find(item => item.id === memberId);

      if (!member) {
        alert("找不到這位團員，請重新整理頁面後再試。");
        return;
      }

      const confirmed = confirm(
        `確定要強制刪除「${member.name}」嗎？\n\n` +
        "此操作會永久刪除團員資料，即使已有歷史訂單也會繼續刪除。\n" +
        "歷史訂單資料會保留，但可能無法再透過團員名單查回姓名。\n\n" +
        "此操作無法直接復原。"
      );

      if (!confirmed) return;

      button.disabled = true;

      try {
        await deleteDoc(doc(db, "lunchMembers", memberId));
        alert(`已刪除團員「${member.name}」的資料。歷史訂單未刪除。`);
      } catch (error) {
        alert("刪除團員失敗：" + error.message);
      } finally {
        button.disabled = false;
      }
    };
  });

  async function moveMember(memberId, direction) {
    if (!admin) return;

    // 依目前畫面排序，老師與團員分開調整
    const sorted = [...members].sort((a, b) => {
      const roleA = a.role === "teacher" ? 1 : 0;
      const roleB = b.role === "teacher" ? 1 : 0;

      if (roleA !== roleB) return roleA - roleB;

      const orderA = Number(a.sortOrder ?? 999999);
      const orderB = Number(b.sortOrder ?? 999999);

      if (orderA !== orderB) return orderA - orderB;

      return (a.name || "").localeCompare(
        b.name || "",
        "zh-Hant-TW-u-co-stroke"
      );
    });

    const member = sorted.find(m => m.id === memberId);
    if (!member) return;

    const role = member.role === "teacher" ? "teacher" : "member";

    const sameRole = sorted.filter(
      m => (m.role === "teacher" ? "teacher" : "member") === role
    );

    const index = sameRole.findIndex(m => m.id === memberId);
    const targetIndex = index + direction;

    if (targetIndex < 0 || targetIndex >= sameRole.length) return;

    [sameRole[index], sameRole[targetIndex]] =
      [sameRole[targetIndex], sameRole[index]];

    try {
      const batch = writeBatch(db);

      sameRole.forEach((m, i) => {
        batch.update(doc(db, "lunchMembers", m.id), {
          sortOrder: i + 1,
          updatedAt: serverTimestamp()
        });
      });

      await batch.commit();
    } catch (error) {
      alert("儲存排序失敗：" + error.message);
    }
  }

  document.querySelectorAll("[data-member-up]").forEach(button => {
    button.onclick = () =>
      moveMember(button.dataset.memberUp, -1);
  });

  document.querySelectorAll("[data-member-down]").forEach(button => {
    button.onclick = () =>
      moveMember(button.dataset.memberDown, 1);
  });
}

function renderSummary(){if(!admin)return;const e=selectedAdminEvent();if(!e){$("summary").innerHTML='<p class="helper">請先建立場次。</p>';return;}const rows=orders.filter(o=>o.eventId===e.id);const totals={};for(const o of rows)for(const i of o.items||[])if(Number(i.qty)>0){if(!totals[i.name])totals[i.name]={price:Number(i.price||0),qty:0,unit:i.unit||( /水餃|鍋貼/.test(i.name)?"顆":"份")};totals[i.name].qty+=Number(i.qty)}const qty=Object.values(totals).reduce((s,x)=>s+x.qty,0),amount=Object.values(totals).reduce((s,x)=>s+x.qty*x.price,0);
const submitted = new Set(
  rows
    .filter(o => (o.items || []).some(i => Number(i.qty) > 0))
    .map(o => o.memberId)
);
const missing = activeMembers().filter(m => !submitted.has(m.id)); $("summary").innerHTML=`<div class="stats"><div class="stat"><span>已提交訂單</span><strong>${rows.length}</strong></div><div class="stat"><span>餐點總份數</span><strong>${qty}</strong></div><div class="stat"><span>預估總金額</span><strong>NT$${amount}</strong></div></div><h4>依餐點統計</h4><div class="table-wrap"><table id="summaryItems"><thead><tr><th>餐點</th><th>單價</th><th>數量</th><th>小計</th></tr></thead><tbody>${Object.entries(totals).map(([n,v])=>`<tr><td>${safe(n)}</td><td>$${v.price}</td><td>${v.qty} ${v.unit}</td><td>$${v.qty*v.price}</td></tr>`).join("")||'<tr><td colspan="4">尚無訂單</td></tr>'}</tbody></table></div><h4>團員訂單明細</h4><div class="table-wrap"><table id="summaryOrders"><thead><tr><th>團員</th><th>餐點</th><th>數量</th><th>備註</th><th>金額</th></tr></thead><tbody>${rows.map(o=>`<tr><td>${safe(o.memberName)}</td><td>${safe((o.items||[]).filter(i=>i.qty>0).map(i=>i.name).join("、")||"未選餐")}</td><td>${(o.items||[]).filter(i=>Number(i.qty||0)>0).map(i=>`${Number(i.qty)} ${i.unit || (/水餃|鍋貼/.test(i.name) ? "顆" : "份")}`).join("、")}</td><td>${safe(o.note||"")}</td><td>$${(o.items||[]).reduce((s,i)=>s+Number(i.qty||0)*Number(i.price||0),0)}</td></tr>`).join("")||'<tr><td colspan="5">尚無訂單</td></tr>'}</tbody></table></div><h4>尚未訂餐</h4><p>${missing.length?missing.map(m=>safe(m.name)).join("、"):"全員皆已提交（仍請核對是否有人自備午餐）"}</p>`;
}

function renderDeleteOrdersList() {
  const box = $("deleteOrdersList");
  const button = $("deleteSelectedOrdersButton");
  if (!box || !button) return;

  if (!admin) {
    box.innerHTML = '<p class="helper">請先以管理者帳號登入。</p>';
    button.disabled = true;
    return;
  }

  if (!orders.length) {
    box.innerHTML = '<p class="helper">目前沒有訂單。</p>';
    button.disabled = true;
    return;
  }

  const sorted = [...orders].sort((a, b) =>
    `${a.eventDate || ""}${a.memberName || ""}`.localeCompare(
      `${b.eventDate || ""}${b.memberName || ""}`,
      "zh-Hant"
    )
  );

  box.innerHTML = sorted.map(order => {
    const items = (order.items || [])
      .filter(item => Number(item.qty || 0) > 0);

    const itemText = items.length
      ? items.map(item =>
          `${safe(item.name)} × ${Number(item.qty)} 份`
           ).join("、")
          : "未選擇餐點";

    const total = items.reduce(
      (sum, item) =>
        sum + Number(item.price || 0) * Number(item.qty || 0),
      0
    );

    return `
      <label class="menu-item" style="display:flex;gap:12px;align-items:flex-start">
        <input type="checkbox" class="delete-order-checkbox"
          value="${safe(order.id)}">
        <span>
          <strong>${safe(order.eventName || "未命名場次")}</strong>
          <br>
          <span class="small-muted">
            ${safe(order.eventDate || "")}｜${safe(order.memberName || "未提供姓名")}
          </span>
          <br>
          <span class="small-muted">${itemText}</span>
          <br>
          <strong>NT$${total.toLocaleString("zh-TW")}</strong>
        </span>
      </label>
    `;
  }).join("");

  button.disabled = true;

  box.querySelectorAll(".delete-order-checkbox").forEach(checkbox => {
    checkbox.addEventListener("change", () => {
      button.disabled =
        !admin ||
        box.querySelectorAll(".delete-order-checkbox:checked").length === 0;
    });
  });
}
// 管理員載入訂單清單
$("loadDeleteOrdersButton").addEventListener("click", async () => {
  if (!admin) {
    alert("只有管理員可以載入訂單清單。");
    return;
  }

  const button = $("loadDeleteOrdersButton");
  button.disabled = true;
  button.textContent = "正在載入...";

  try {
    renderDeleteOrdersList();
    button.textContent = "重新載入訂單清單";
  } catch (error) {
    alert("載入訂單清單失敗：" + error.message);
    button.textContent = "載入訂單清單";
  } finally {
    button.disabled = false;
  }
});
async function deleteSelectedOrders() {
  if (!admin || !auth.currentUser || auth.currentUser.isAnonymous) {
    alert("只有已授權的管理者可以刪除訂單。");
    return;
  }

  const box = $("deleteOrdersList");
  const selected = [
    ...box.querySelectorAll(".delete-order-checkbox:checked")
  ].map(input => input.value);

if (!selected.length) {
  alert("請先勾選要刪除的訂單。");
  return;
}

  const confirmed = confirm(
    `確定要刪除選取的 ${selected.length} 筆訂單及其摘要嗎？\n\n` +
    "此操作無法直接復原，正式訂單也會一併刪除，請確認訂單內容。"
  );

  if (!confirmed) return;

  const button = $("deleteSelectedOrdersButton");
  button.disabled = true;

  try {
    // 只從目前已載入的訂單中取得管理者勾選的 ID
    const selectedOrders = orders.filter(order =>
      selected.includes(order.id)
    );

    if (selectedOrders.length !== selected.length) {
      throw new Error("訂單清單已變更，請重新載入後再試。");
    }

    // Firestore 單次 batch 最多 500 個寫入操作。
    // 每筆訂單最多刪除訂單文件與摘要文件，共 2 個操作。
    for (let i = 0; i < selectedOrders.length; i += 200) {
      const chunk = selectedOrders.slice(i, i + 200);
      const batch = writeBatch(db);

      for (const order of chunk) {
        batch.delete(doc(db, "lunchOrders", order.id));
        batch.delete(doc(db, "lunchOrderSummaries", order.id));
      }

      await batch.commit();
    }

    alert(`已刪除 ${selectedOrders.length} 筆訂單及其摘要。`);
    $("deleteOrdersList").innerHTML =
      '<p class="helper">刪除完成，請重新載入訂單清單確認。</p>';

    renderSummary();
  } catch (error) {
    alert("刪除失敗：" + error.message);
  } finally {
    button.disabled = false;
  }
}
// ================================
// 慶功宴菜單編輯
// ================================

let celebrationDraftItems = [];

// 依照慶功宴場次載入專屬餐點分類
function renderCelebrationCategorySelect(event) {
  const select = $("celebrationNewItemCategory");

  if (!select) return;

  if (!event) {
    select.innerHTML = `
      <option value="">請先選擇慶功宴場次</option>
    `;
    return;
  }

  let categories = Array.isArray(event.categories)
    ? event.categories.filter(Boolean)
    : [];

  if (!categories.length) {
    categories = [
      ...new Set(
        (event.items || []).map(item => item.category || "單品")
      )
    ];
  }

  if (!categories.length) {
    categories = ["單品"];
  }

  select.innerHTML = categories.map(category => `
    <option value="${safe(category)}">
      ${safe(category)}
    </option>
  `).join("");
}

// 顯示目前場次的分類管理清單



function renderCelebrationCategoryList(event) {
  const box = $("celebrationCategoryList");

  if (!box) return;

  if (!event) {
    box.innerHTML = '<p class="empty">請先選擇慶功宴場次。</p>';
    return;
  }

  const categories = Array.isArray(event.categories)
    ? [...event.categories]
    : [...new Set(
        (event.items || []).map(item => item.category || "單品")
      )];

  box.innerHTML = categories.length
    ? categories.map((category, index) => `
        <div class="editor-row">
          <strong>${safe(category)}</strong>

          <button
            type="button"
            class="button secondary"
            data-move-celebration-category="${index}"
            data-direction="-1"
            ${index === 0 ? "disabled" : ""}
          >上移</button>

          <button
            type="button"
            class="button secondary"
            data-move-celebration-category="${index}"
            data-direction="1"
            ${index === categories.length - 1 ? "disabled" : ""}
          >下移</button>

          <button
            type="button"
            class="button secondary"
            data-edit-celebration-category="${index}"
          >修改名稱</button>

          <button
            type="button"
            class="button danger"
            data-delete-celebration-category="${index}"
          >刪除</button>
        </div>
      `).join("")
    : '<p class="empty">目前尚無分類。</p>';

  // 修改分類名稱
  box.querySelectorAll("[data-edit-celebration-category]").forEach(button => {
    button.onclick = async () => {
      if (!admin) {
        alert("只有管理者可以修改分類。");
        return;
      }

      const index = Number(button.dataset.editCelebrationCategory);
      const oldCategory = categories[index];

      const newCategory = prompt("請輸入新的分類名稱：", oldCategory);

      if (newCategory === null) return;

      const trimmedCategory = newCategory.trim();

      if (!trimmedCategory) {
        alert("分類名稱不可空白。");
        return;
      }

      if (
        trimmedCategory !== oldCategory &&
        categories.includes(trimmedCategory)
      ) {
        alert("這個分類名稱已經存在。");
        return;
      }

      const updatedCategories = [...categories];
      updatedCategories[index] = trimmedCategory;

      const updatedItems = (event.items || []).map(item => ({
        ...item,
        category: (item.category || "單品") === oldCategory
          ? trimmedCategory
          : (item.category || "單品")
      }));

      try {
        await updateDoc(doc(db, "celebrationEvents", event.id), {
          categories: updatedCategories,
          items: updatedItems,
          updatedAt: serverTimestamp()
        });

        event.categories = updatedCategories;
        event.items = updatedItems;

        celebrationDraftItems = updatedItems.map(item => ({
          unit: "份",
          ...item
        }));

        renderCelebrationCategorySelect(event);
        renderCelebrationCategoryList(event);
        renderCelebrationMenuEditor();
        renderCelebrationOrderMenu();

        alert("分類名稱修改成功！");
      } catch (error) {
        console.error("修改慶功宴分類失敗：", error);
        alert("修改分類失敗：" + error.message);
      }
    };
  });

  // 刪除分類
  box.querySelectorAll("[data-delete-celebration-category]").forEach(button => {
    button.onclick = async () => {
      if (!admin) {
        alert("只有管理者可以刪除分類。");
        return;
      }

      const index = Number(button.dataset.deleteCelebrationCategory);
      const category = categories[index];

      const usedItems = (event.items || []).filter(item =>
        (item.category || "單品") === category
      );

      if (usedItems.length > 0) {
        alert(
          `「${category}」目前還有 ${usedItems.length} 道餐點使用，請先將餐點改到其他分類，再刪除此分類。`
        );
        return;
      }

      if (!confirm(`確定要刪除「${category}」分類嗎？`)) return;

      const updatedCategories = categories.filter(
        item => item !== category
      );

      try {
        await updateDoc(doc(db, "celebrationEvents", event.id), {
          categories: updatedCategories,
          updatedAt: serverTimestamp()
        });

        event.categories = updatedCategories;

        renderCelebrationCategorySelect(event);
        renderCelebrationCategoryList(event);
        renderCelebrationMenuEditor();
        renderCelebrationOrderMenu();

        alert("分類刪除成功！");
      } catch (error) {
        console.error("刪除慶功宴分類失敗：", error);
        alert("刪除分類失敗：" + error.message);
      }
    };
  });

  // 分類排序
  box.querySelectorAll("[data-move-celebration-category]").forEach(button => {
    button.onclick = async () => {
      if (!admin) {
        alert("只有管理者可以調整分類順序。");
        return;
      }

      const index = Number(button.dataset.moveCelebrationCategory);
      const direction = Number(button.dataset.direction);
      const targetIndex = index + direction;

      if (targetIndex < 0 || targetIndex >= categories.length) return;

      const updatedCategories = [...categories];

      [
        updatedCategories[index],
        updatedCategories[targetIndex]
      ] = [
        updatedCategories[targetIndex],
        updatedCategories[index]
      ];

      try {
        await updateDoc(doc(db, "celebrationEvents", event.id), {
          categories: updatedCategories,
          updatedAt: serverTimestamp()
        });

        event.categories = updatedCategories;

        renderCelebrationCategorySelect(event);
        renderCelebrationCategoryList(event);
        renderCelebrationOrderMenu();

        alert("分類順序已更新！");
      } catch (error) {
        console.error("調整分類順序失敗：", error);
        alert("調整分類順序失敗：" + error.message);
      }
    };
  });
}


// 複製其他慶功宴場次的分類
$("copyCelebrationCategoryButton").addEventListener("click", async () => {
  if (!admin) {
    alert("只有管理者可以複製分類。");
    return;
  }

  const targetEventId = $("celebrationMenuEvent").value;
  const sourceEventId = $("celebrationCopyCategoryEvent").value;

  if (!targetEventId) {
    alert("請先選擇目前要設定的慶功宴場次。");
    return;
  }

  if (!sourceEventId) {
    alert("請先選擇分類來源場次。");
    return;
  }

  if (targetEventId === sourceEventId) {
    alert("不能複製目前場次自己的分類。");
    return;
  }

  const targetEvent = celebrationEvents.find(
    event => event.id === targetEventId
  );

  const sourceEvent = celebrationEvents.find(
    event => event.id === sourceEventId
  );

  if (!targetEvent || !sourceEvent) {
    alert("找不到來源或目標慶功宴場次。");
    return;
  }

 const sourceCategories = Array.isArray(sourceEvent.categories)
  ? sourceEvent.categories
  : [...new Set(
      (sourceEvent.items || []).map(item => item.category || "單品")
    )];

const targetCategories = Array.isArray(targetEvent.categories)
  ? targetEvent.categories
  : [...new Set(
      (targetEvent.items || []).map(item => item.category || "單品")
    )];

const mergedCategories = [
  ...new Set([
    ...targetCategories,
    ...sourceCategories
  ])
];

  if (!sourceCategories.length) {
    alert("來源場次目前沒有分類可以複製。");
    return;
  }

  if (!confirm(
    `確定要將「${sourceEvent.name}」的分類複製到「${targetEvent.name}」嗎？\n\n目前場次原有分類將被取代，但不會複製餐點或訂單。`
  )) {
    return;
  }

  try {
    await updateDoc(doc(db, "celebrationEvents", targetEventId), {
  categories: mergedCategories,
  updatedAt: serverTimestamp()
});

targetEvent.categories = [...mergedCategories];

    renderCelebrationCategorySelect(targetEvent);
    renderCelebrationCategoryList(targetEvent);
    renderCelebrationMenuEditor();
    renderCelebrationOrderMenu();

    alert("分類複製成功！");
  } catch (error) {
    console.error("複製慶功宴分類失敗：", error);
    alert("複製分類失敗：" + error.message);
  }
});

// 新增慶功宴專屬分類
$("addCelebrationCategoryButton").addEventListener("click", async () => {
  if (!admin) {
    alert("只有管理者可以設定分類。");
    return;
  }

  const eventId = $("celebrationMenuEvent").value;

  if (!eventId) {
    alert("請先選擇慶功宴場次。");
    return;
  }

  const input = $("celebrationNewCategoryName");
  const category = input.value.trim();

  if (!category) {
    alert("請輸入分類名稱。");
    return;
  }

  const event = celebrationEvents.find(item => item.id === eventId);

  if (!event) {
    alert("找不到目前選擇的慶功宴場次。");
    return;
  }

  const categories = Array.isArray(event.categories)
    ? [...event.categories]
    : [...new Set(
        (event.items || []).map(item => item.category || "單品")
      )];

  if (categories.includes(category)) {
    alert("這個分類已經存在。");
    return;
  }

  categories.push(category);

  try {
    await updateDoc(doc(db, "celebrationEvents", eventId), {
      categories,
      updatedAt: serverTimestamp()
    });

    event.categories = categories;
    input.value = "";

    renderCelebrationCategorySelect(event);
    renderCelebrationCategoryList(event);
    renderCelebrationMenuEditor();
    renderCelebrationOrderMenu();

    alert("分類新增成功！");
  } catch (error) {
    console.error("新增慶功宴分類失敗：", error);
    alert("新增分類失敗：" + error.message);
  }
});
// 慶功宴網址 AI 辨識結果暫存
let celebrationUrlRecognizedItems = [];

// 顯示慶功宴網址 AI 辨識結果
function renderCelebrationUrlRecognizedItems() {
  const eventId = $("celebrationMenuEvent").value;

  const event = celebrationEvents.find(
    item => item.id === eventId
  );

  let categories = Array.isArray(event?.categories)
    ? [...event.categories]
    : [];

  if (!categories.length) {
    categories = [
      ...new Set(
        (event?.items || []).map(item => item.category || "單品")
      )
    ];
  }

if (!categories.length) {
  categories = ["其他"];
}

  $("celebrationMenuUrlList").innerHTML =
    celebrationUrlRecognizedItems.map((item, i) => `
      <div class="editor-row">
        <div>
          <label>餐點名稱</label>
          <input
            data-celebration-url-name="${i}"
            value="${safe(item.name)}"
          >
        </div>

        <div>
          <label>餐點分類</label>
          <select data-celebration-url-category="${i}">
            ${categories.map(category => `
              <option
                value="${safe(category)}"
                ${(item.category || categories[0]) === category ? "selected" : ""}
              >
                ${safe(category)}
              </option>
            `).join("")}
          </select>
        </div>

        <div>
          <label>單價（元）</label>
          <div class="celebration-quantity-control">
  <button
    type="button"
    class="celebration-quantity-minus"
    data-prefix="${prefix}"
    data-item-id="${safe(item.id)}"
    aria-label="減少數量"
  >－</button>

  <input
    type="number"
    min="0"
    step="1"
    value="0"
    data-${prefix}-meal="${safe(item.id)}"
  >

  <button
    type="button"
    class="celebration-quantity-plus"
    data-prefix="${prefix}"
    data-item-id="${safe(item.id)}"
    aria-label="增加數量"
  >＋</button>
</div>
        </div>
      </div>
    `).join("");

  document.querySelectorAll("[data-celebration-url-name]").forEach(el => {
    el.onchange = () => {
      celebrationUrlRecognizedItems[
        Number(el.dataset.celebrationUrlName)
      ].name = el.value.trim();
    };
  });

  document.querySelectorAll("[data-celebration-url-category]").forEach(el => {
    el.onchange = () => {
      celebrationUrlRecognizedItems[
        Number(el.dataset.celebrationUrlCategory)
      ].category = el.value;
    };
  });

  document.querySelectorAll("[data-celebration-url-price]").forEach(el => {
    el.onchange = () => {
      celebrationUrlRecognizedItems[
        Number(el.dataset.celebrationUrlPrice)
      ].price = Math.max(0, Number(el.value || 0));
    };
  });
}
// 確認匯入 AI 網址辨識的慶功宴菜單
$("applyCelebrationMenuUrlButton").addEventListener("click", () => {
  if (!admin) {
    alert("只有管理者可以匯入菜單。");
    return;
  }

  const eventId = $("celebrationMenuEvent").value;

  if (!eventId) {
    alert("請先選擇慶功宴場次。");
    return;
  }

  if (!celebrationUrlRecognizedItems.length) {
    alert("目前沒有可匯入的辨識結果。");
    return;
  }

    const selectedEvent = celebrationEvents.find(
    event => event.id === eventId
  );

  const allowedCategories = Array.isArray(selectedEvent?.categories)
    ? selectedEvent.categories
    : [];
  console.warn("網址辨識場次資料：", selectedEvent);
  console.warn("網址辨識場次分類：", allowedCategories);
  if (!allowedCategories.length) {
    alert("目前場次尚未建立餐點分類，無法匯入。");
    return;
  }
  
  // 取得最後修改的餐點名稱
  document.querySelectorAll("[data-celebration-url-name]").forEach(input => {
    celebrationUrlRecognizedItems[
      Number(input.dataset.celebrationUrlName)
    ].name = input.value.trim();
  });

  // 取得最後修改的分類
  document.querySelectorAll("[data-celebration-url-category]").forEach(input => {
    celebrationUrlRecognizedItems[
      Number(input.dataset.celebrationUrlCategory)
    ].category = input.value;
  });

  // 取得最後修改的價格
  document.querySelectorAll("[data-celebration-url-price]").forEach(input => {
    celebrationUrlRecognizedItems[
      Number(input.dataset.celebrationUrlPrice)
    ].price = Number(input.value || 0);
  });

    const invalidCategory = celebrationUrlRecognizedItems.some(item =>
    !allowedCategories.includes(item.category)
  );

  if (invalidCategory) {
    alert("辨識結果包含目前場次尚未建立的分類，請重新確認餐點分類。");
    return;
  }
  const invalid = celebrationUrlRecognizedItems.some(item =>
    !item.name ||
    !Number.isFinite(Number(item.price)) ||
    Number(item.price) <= 0
  );

  if (invalid) {
    alert("請確認每道餐點都有名稱，且價格必須大於 0。");
    return;
  }

  if (!confirm(
    `確定將 ${celebrationUrlRecognizedItems.length} 道餐點追加到目前慶功宴菜單嗎？\n\n原有餐點不會被刪除。`
  )) {
    return;
  }

  const newItems = celebrationUrlRecognizedItems.map(item => ({
    id: crypto.randomUUID(),
    name: item.name,
    category: item.category || "其他",
    unit: "份",
    price: Number(item.price)
  }));

  celebrationDraftItems = [
    ...celebrationDraftItems,
    ...newItems
  ];

  renderCelebrationMenuEditor();

  $("celebrationMenuUrlResults").classList.add("hidden");

  $("celebrationMenuUrlStatus").textContent =
    `已追加 ${newItems.length} 道餐點至編輯清單，請按「儲存慶功宴菜單」完成儲存。`;

  celebrationUrlRecognizedItems = [];

  alert("餐點已追加至編輯清單，尚未寫入資料庫。");
});

// 顯示慶功宴菜單
// ================================

function renderCelebrationMenuEditor() {
  const eventId = $("celebrationMenuEvent").value;

  const event = celebrationEvents.find(
    item => item.id === eventId
  );

  let categories = Array.isArray(event?.categories)
    ? [...event.categories]
    : [];

  if (!categories.length) {
    categories = [
      ...new Set(
        (event?.items || []).map(item => item.category || "單品")
      )
    ];
  }

  // 確保草稿中既有餐點的分類也能顯示
  celebrationDraftItems.forEach(item => {
    const category = item.category || "單品";

    if (!categories.includes(category)) {
      categories.push(category);
    }
  });

  if (!categories.length) {
    categories = ["單品"];
  }

  $("celebrationMenuEditor").innerHTML =
    celebrationDraftItems.map((it, i) => `
      <div class="editor-row">

        <div>
          <label>餐點名稱</label>
          <input
            data-celebration-name="${i}"
            value="${safe(it.name)}"
            placeholder="例如：雞腿飯、水餃"
          >
        </div>

        <div>
          <label>餐點分類</label>
          <select data-celebration-category="${i}">
            ${categories.map(category => `
              <option
                value="${safe(category)}"
                ${(it.category || "單品") === category ? "selected" : ""}
              >
                ${safe(category)}
              </option>
            `).join("")}
          </select>
        </div>

        <div>
          <label>計價方式</label>
          <select data-celebration-unit="${i}">
            <option value="份"
              ${(it.unit || "份") === "份" ? "selected" : ""}>
              按份計價
            </option>
            <option value="顆"
              ${it.unit === "顆" ? "selected" : ""}>
              按顆計價
            </option>
          </select>
        </div>

        <div>
          <label>單價（元）</label>
          <input
            data-celebration-price="${i}"
            type="number"
            min="0"
            value="${Number(it.price || 0)}"
          >
        </div>

        <button
          type="button"
          class="button danger"
          data-celebration-remove="${i}"
        >刪除</button>

      </div>
    `).join("");
  // ================================
  // 清空本場次菜單
  // ================================
  const clearButton = document.createElement("button");

  clearButton.type = "button";
  clearButton.className = "button danger";
  clearButton.textContent = "清空本場次菜單";

  $("celebrationMenuEditor").prepend(clearButton);

  clearButton.addEventListener("click", async () => {
    if (!admin) {
      alert("只有管理者可以清空菜單。");
      return;
    }

    const currentEventId = $("celebrationMenuEvent").value;

    if (!currentEventId) {
      alert("請先選擇慶功宴場次。");
      return;
    }

    if (!confirm(
      "確定要清空目前場次的所有餐點嗎？\n\n保留分類、場次及報名資料，但不會刪除既有訂單紀錄。"
    )) {
      return;
    }

    try {
      clearButton.disabled = true;

      await updateDoc(
        doc(db, "celebrationEvents", currentEventId),
        {
          items: [],
          updatedAt: serverTimestamp()
        }
      );

      // 清空本機菜單草稿
      celebrationDraftItems = [];

      // 更新本機場次資料
      const currentEvent = celebrationEvents.find(
        item => item.id === currentEventId
      );

      if (currentEvent) {
        currentEvent.items = [];
      }

      // 重新顯示菜單管理畫面
      renderCelebrationMenuEditor();
      renderCelebrationOrderMenu();

      alert("本場次菜單已清空！原有分類及報名資料均已保留。");

    } catch (error) {
      console.error("清空慶功宴菜單失敗：", error);
      alert("清空失敗：" + error.message);

    } finally {
      clearButton.disabled = false;
    }
  });
  
  // 餐點名稱
  document.querySelectorAll("[data-celebration-name]").forEach(el =>
    el.onchange = () => {
      celebrationDraftItems[
        Number(el.dataset.celebrationName)
      ].name = el.value.trim();
    }
  );

  // 餐點分類
  document.querySelectorAll("[data-celebration-category]").forEach(el =>
    el.onchange = () => {
      celebrationDraftItems[
        Number(el.dataset.celebrationCategory)
      ].category = el.value;
    }
  );

  // 計價方式
  document.querySelectorAll("[data-celebration-unit]").forEach(el =>
    el.onchange = () => {
      celebrationDraftItems[
        Number(el.dataset.celebrationUnit)
      ].unit = el.value;
    }
  );

  // 單價
  document.querySelectorAll("[data-celebration-price]").forEach(el =>
    el.onchange = () => {
      celebrationDraftItems[
        Number(el.dataset.celebrationPrice)
      ].price = Math.max(0, Number(el.value || 0));
    }
  );

  // 刪除餐點
  document.querySelectorAll("[data-celebration-remove]").forEach(el =>
    el.onclick = () => {
      celebrationDraftItems.splice(
        Number(el.dataset.celebrationRemove),
        1
      );

      renderCelebrationMenuEditor();
    }
  );
}
console.log("已執行到慶功宴網址辨識事件綁定位置");
// 點擊 AI 辨識慶功宴菜單網址
$("recognizeCelebrationMenuUrlButton").addEventListener("click", async () => {
  console.error("測試：網址辨識事件已觸發");
  const button = $("recognizeCelebrationMenuUrlButton");
  const status = $("celebrationMenuUrlStatus");
  const menuUrl = $("celebrationMenuUrl").value.trim();

  try {
    if (!currentUser || currentUser.isAnonymous || !admin) {
      alert("只有管理員可以使用 AI 菜單辨識。");
      return;
    }

    if (!menuUrl) {
      alert("請先輸入餐廳菜單網址。");
      return;
    }

    if (!$("celebrationMenuEvent").value) {
      alert("請先選擇慶功宴場次。");
      return;
    }

    if (!$("menuAiBridge")) {
      throw new Error("AI 辨識服務尚未載入，請重新整理網頁。");
    }

    button.disabled = true;
    status.textContent = "正在送出菜單網址，請稍候……";
    status.classList.remove("hidden");
    $("celebrationMenuUrlResults").classList.add("hidden");

    celebrationUrlRecognizedItems = [];

    const idToken = await currentUser.getIdToken();

    const requestId =
      Date.now().toString() + "-" +
      Math.random().toString(36).slice(2);

    // 傳送網址至 Apps Script
    const form = document.createElement("form");

    form.method = "POST";
    form.action =
      "https://script.google.com/macros/s/AKfycbxyd3D9X_B25IXQILQ4sRFJXu34mApwwPLf2uM6TlluLGvadu6b3nBCRlTdteq6gsK9gQ/exec";
    form.target = "menuAiBridge";
    form.style.display = "none";

   
const selectedEvent = celebrationEvents.find(
  event => event.id === $("celebrationMenuEvent").value
);

const allowedCategories = Array.isArray(selectedEvent?.categories)
  ? selectedEvent.categories
  : [];

const fields = {
  idToken,
  menuUrl,
  requestId,
  allowedCategories: JSON.stringify(allowedCategories)
};


    Object.entries(fields).forEach(([name, value]) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    });

    document.body.appendChild(form);
    form.submit();
    form.remove();

    status.textContent = "AI 正在讀取菜單並辨識，請稍候……";

// 每 5 秒檢查一次辨識結果，最多等待 30 分鐘
let completed = false;

for (let i = 0; i < 360; i++) {
  await new Promise(resolve => setTimeout(resolve, 5000));
      
      const jobSnapshot = await getDoc(
        doc(db, "menuAiJobs", requestId)
      );

      if (!jobSnapshot.exists()) {
        continue;
      }

      const job = jobSnapshot.data();

      if (job.ownerUid !== currentUser.uid) {
        throw new Error("辨識結果帳號不符。");
      }

      if (job.status === "error") {
        throw new Error(job.message || "菜單網址辨識失敗。");
      }

      if (job.status === "done") {
        celebrationUrlRecognizedItems = job.items || [];

        renderCelebrationUrlRecognizedItems();

        $("celebrationMenuUrlResults").classList.remove("hidden");

        status.textContent =
          `成功辨識 ${celebrationUrlRecognizedItems.length} 個餐點，請確認名稱、分類及價格。`;

        completed = true;
        break;
      }
    }

    if (!completed) {
      throw new Error("等待辨識結果逾時，請稍後重新嘗試。");
    }

  } catch (error) {
    console.error("慶功宴菜單網址辨識失敗：", error);
    status.textContent = "辨識失敗：" + error.message;

  } finally {
    button.disabled = false;
  }
});
// ================================
// 慶功宴：顯示家長與學生共用菜單
// ================================

// ================================
// 慶功宴：整理報名餐點資料
// ================================

function getCelebrationSelectedItems(prefix, event) {
  const selectedItems = [];

  (event.items || []).forEach(item => {
    const input = document.querySelector(
      `[data-${prefix}-meal="${item.id}"]`
    );

    const qty = Math.max(
      0,
      Math.floor(Number(input?.value || 0))
    );

    if (qty > 0) {
      selectedItems.push({
        itemId: item.id,
        name: item.name,
        unit: item.unit === "顆" ? "顆" : "份",
        price: Number(item.price),
        qty,
        subtotal: Number(item.price) * qty
      });
    }
  });

  return selectedItems;
}
// 載入已儲存的慶功宴報名資料
function restoreCelebrationRegistration(prefix, memberId) {
  const type = prefix === "member" ? "member" : "parent";

  const registration = celebrationRegistrations.find(item =>
    item.eventId === selectedCelebrationEventId &&
    item.type === type &&
    item.memberId === memberId
  );

  const inputs = document.querySelectorAll(
    `[data-${prefix}-meal]`
  );

  inputs.forEach(input => {
    const savedItem = registration?.items?.find(
      item => item.itemId === input.dataset[`${prefix}Meal`]
    );

    input.value = savedItem ? savedItem.qty : 0;
  });

  if (prefix === "parent") {
    $("celebrationAdultCount").value =
      registration?.adultCount ?? 1;

    $("celebrationChildCount").value =
      registration?.childCount ?? 0;

    $("celebrationChildCutlery").value =
      registration?.childCutlery || "不需要";
  }

  const button = prefix === "member"
    ? $("submitCelebrationMemberButton")
    : $("submitCelebrationParentButton");

  button.textContent = registration ? "更新" : "送出";

  renderCelebrationSelectedItems(prefix);
}
function getCelebrationTotal(items) {
  return items.reduce(
    (sum, item) => sum + Number(item.subtotal || 0),
    0
  );
}
// 慶功宴：顯示已選餐點與金額
function renderCelebrationSelectedItems(prefix) {
  const event = celebrationEvents.find(
    item => item.id === selectedCelebrationEventId
  );

  const box = prefix === "member"
    ? $("celebrationMemberSelectedItems")
    : $("celebrationParentSelectedItems");

  if (!box) return;

  if (!event) {
    box.innerHTML = `
      <h4>${prefix === "member" ? "學生／老師餐點" : "家長餐點"}</h4>
      <p class="empty">請先選擇慶功宴。</p>
    `;
    return;
  }

  const items = getCelebrationSelectedItems(prefix, event);
  const total = getCelebrationTotal(items);

  const title = prefix === "member"
    ? "學生／老師餐點"
    : "家長餐點";

  if (!items.length) {
    box.innerHTML = `
      <h4>${title}</h4>
      <p class="empty">尚未選擇餐點。</p>
      <strong>總計：0 元</strong>
    `;
    return;
  }

  box.innerHTML = `
    <h4>${title}</h4>
    ${items.map(item => `
      <div class="menu-item">
        <span>
          ${safe(item.name)} × ${item.qty}
          ${safe(item.unit)}
        </span>
        <strong>${item.subtotal} 元</strong>
      </div>
    `).join("")}
    <hr>
    <strong>總計：${total} 元</strong>
  `;
}

// 慶功宴：公開顯示學生／老師點餐總覽
function renderCelebrationPublicMemberOrders() {
  const box = $("celebrationPublicMemberOrders");

  if (!box) return;

  const eventId = selectedCelebrationEventId;

  if (!eventId) {
    box.innerHTML =
      '<p class="empty">請先選擇慶功宴場次。</p>';
    return;
  }

  const registrations = celebrationRegistrations
    .filter(item =>
      item.eventId === eventId &&
      item.type === "member"
    )
    .sort((a, b) =>
      (a.memberName || "").localeCompare(
        b.memberName || "",
        "zh-Hant"
      )
    );

  if (!registrations.length) {
    box.innerHTML =
      '<p class="empty">目前尚無學生／老師點餐紀錄。</p>';
    return;
  }

  box.innerHTML = registrations.map(registration => {
    const items = (registration.items || [])
      .filter(item => Number(item.qty || 0) > 0);

    return `
      <div class="subpanel">
        <strong>${safe(registration.memberName || "未命名")}</strong>
        ${
          items.length
            ? `
              <ul>
                ${items.map(item => `
                  <li>
                    ${safe(item.name)} ×
                    ${Number(item.qty)}
                    ${safe(item.unit || "份")}
                  </li>
                `).join("")}
              </ul>
            `
            : '<p class="empty">尚未選擇餐點。</p>'
        }
      </div>
    `;
  }).join("");
}
// 慶功宴：監聽餐點數量及增減按鈕
function bindCelebrationMealInputs() {
  ["member", "parent"].forEach(prefix => {
    const box = prefix === "member"
      ? $("celebrationMemberMenu")
      : $("celebrationParentMenu");

    if (!box) return;

    // 直接輸入數量時更新金額
    box.querySelectorAll("input[type='number']").forEach(input => {
      input.addEventListener("input", () => {
        renderCelebrationSelectedItems(prefix);
      });

      input.addEventListener("change", () => {
        input.value = Math.max(
          0,
          Math.floor(Number(input.value) || 0)
        );

        renderCelebrationSelectedItems(prefix);
      });
    });

    // 增加數量
    box.querySelectorAll(".celebration-quantity-plus").forEach(button => {
      button.addEventListener("click", () => {
        const input = button
          .closest(".celebration-quantity-control")
          ?.querySelector("input[type='number']");

        if (!input) return;

        input.value = Math.max(
          0,
          Math.floor(Number(input.value) || 0)
        ) + 1;

        renderCelebrationSelectedItems(prefix);
      });
    });

    // 減少數量
    box.querySelectorAll(".celebration-quantity-minus").forEach(button => {
      button.addEventListener("click", () => {
        const input = button
          .closest(".celebration-quantity-control")
          ?.querySelector("input[type='number']");

        if (!input) return;

        input.value = Math.max(
          0,
          Math.floor(Number(input.value) || 0) - 1
        );

        renderCelebrationSelectedItems(prefix);
      });
    });
  });
}

function renderCelebrationOrderMenu() {
  const event = celebrationEvents.find(
    item => item.id === selectedCelebrationEventId
  );

  const memberBox = $("celebrationMemberMenu");
  const parentBox = $("celebrationParentMenu");
  // 重新建立菜單前，保存已輸入的餐點數量
  const previousQuantities = {
    member: {},
    parent: {}
  };

  ["member", "parent"].forEach(prefix => {
    const box = prefix === "member" ? memberBox : parentBox;

    if (!box) return;

    box.querySelectorAll("input[type='number']").forEach(input => {
      const itemId = input.dataset[`${prefix}Meal`];

      if (itemId) {
        previousQuantities[prefix][itemId] = input.value;
      }
    });
  });
  
  if (!event) {
    if (memberBox) {
      memberBox.innerHTML =
        '<p class="empty">請先選擇慶功宴。</p>';
    }

    if (parentBox) {
      parentBox.innerHTML =
        '<p class="empty">請先選擇慶功宴。</p>';
    }

    renderCelebrationSelectedItems("member");
    renderCelebrationSelectedItems("parent");
    return;
  }

  const items = event.items || [];

  if (!items.length) {
    if (memberBox) {
      memberBox.innerHTML =
        '<p class="empty">此場次尚未設定菜單。</p>';
    }

    if (parentBox) {
      parentBox.innerHTML =
        '<p class="empty">此場次尚未設定菜單。</p>';
    }

    renderCelebrationSelectedItems("member");
    renderCelebrationSelectedItems("parent");
    return;
  }

const menuHTML = (prefix) => {
  const categories = Array.isArray(event.categories)
    ? event.categories
    : [
        ...new Set(
          items.map(item => item.category || "單品")
        )
      ];

  const validCategories = categories.filter(category =>
    items.some(item => (item.category || "單品") === category)
  );

  const categoryOptions = validCategories.map(category => `
    <option value="${safe(category)}">${safe(category)}</option>
  `).join("");

  return `
    <div class="celebration-category-selector">
      <label for="${prefix}CategorySelect">選擇餐點分類</label>
      <select id="${prefix}CategorySelect">
        ${categoryOptions}
      </select>
    </div>

    ${validCategories.map((category, index) => {
      const categoryItems = items.filter(item =>
        (item.category || "單品") === category
      );

      return `
        <section
          class="celebration-category-group"
          data-category-group="${prefix}"
          data-category="${safe(category)}"
          style="${index === 0 ? "" : "display:none;"}"
        >
          <details
            class="celebration-menu-details"
            ${index === 0 ? "open" : ""}
          >
            <summary class="celebration-menu-category">
              ${safe(category)}
              （${categoryItems.length} 道餐點）
            </summary>

            ${categoryItems.map(item => `
              <div class="editor-row">
                <div>
                  <strong>${safe(item.name)}</strong>
                  <div class="menu-price">
                    ${Number(item.price)} 元／${safe(item.unit || "份")}
                  </div>
                </div>

                <div>
                  <label>數量</label>
                  <input
                    type="number"
                    min="0"
                    value="0"
                    data-${prefix}-meal="${safe(item.id)}"
                  >
                </div>
              </div>
            `).join("")}
          </details>
        </section>
      `;
    }).join("")}
  `;
};

  if (memberBox) {
    memberBox.innerHTML =
      '<h4>學生／老師餐點</h4>' + menuHTML("member");
  }

  if (parentBox) {
    parentBox.innerHTML =
      '<h4>家長餐點</h4>' + menuHTML("parent");
  }
  // 菜單重新建立後，還原先前輸入的餐點數量
  ["member", "parent"].forEach(prefix => {
    const box = prefix === "member"
      ? memberBox
      : parentBox;

    if (!box) return;

    box.querySelectorAll("input[type='number']").forEach(input => {
      const itemId = input.dataset[`${prefix}Meal`];

      if (
        itemId &&
        previousQuantities[prefix][itemId] !== undefined
      ) {
        input.value = previousQuantities[prefix][itemId];
      }
    });
  });
  
  // 家長與學生／老師切換餐點分類
  ["member", "parent"].forEach(prefix => {
    const select = $(`${prefix}CategorySelect`);
    if (!select) return;

    select.addEventListener("change", () => {
      const selectedCategory = select.value;

      document
        .querySelectorAll(`[data-category-group="${prefix}"]`)
        .forEach(group => {
          group.style.display =
            group.dataset.category === selectedCategory
              ? ""
              : "none";
        });
    });
  });
  
  bindCelebrationMealInputs();

  renderCelebrationSelectedItems("member");
  renderCelebrationSelectedItems("parent");
}

// ================================
// 慶功宴：選擇場次
// ================================

$("celebrationMenuEvent").addEventListener("change", () => {
  const eventId = $("celebrationMenuEvent").value;

  const event = celebrationEvents.find(
    item => item.id === eventId
  );

  celebrationDraftItems = event
    ? (event.items || []).map(item => ({
        unit: "份",
        ...item
      }))
    : [];
  
 renderCelebrationCategorySelect(event);
 renderCelebrationCategoryList(event);
  
  renderCelebrationMenuEditor();

  $("celebrationMenuMessage").classList.add("hidden");
});


// ================================
// 慶功宴：新增餐點
// ================================

$("addCelebrationMenuItemButton").addEventListener("click", () => {
  if (!admin) {
    alert("只有管理者可以設定菜單。");
    return;
  }

  if (!$("celebrationMenuEvent").value) {
    alert("請先選擇慶功宴場次。");
    return;
  }

const category = $("celebrationNewItemCategory").value;

if (!category) {
  alert("請先確認目前場次已有餐點分類。");
  return;
}

celebrationDraftItems.push({
  id: crypto.randomUUID(),
  name: "",
  category,
  unit: "份",
  price: 0
});

renderCelebrationMenuEditor();
});
// ================================
// 慶功宴：儲存菜單
// ================================

$("saveCelebrationMenuButton").addEventListener("click", async () => {

  if (!admin) {
    alert("只有管理者可以儲存菜單。");
    return;
  }

  const eventId = $("celebrationMenuEvent").value;

  if (!eventId) {
    alert("請先選擇慶功宴場次。");
    return;
  }

  // 取得最新餐點名稱
  document.querySelectorAll("[data-celebration-name]").forEach(input => {
    celebrationDraftItems[
      Number(input.dataset.celebrationName)
    ].name = input.value.trim();
  });
// 取得餐點分類
document.querySelectorAll("[data-celebration-category]").forEach(input => {
  celebrationDraftItems[
    Number(input.dataset.celebrationCategory)
  ].category = input.value;
});
  // 取得計價方式
  document.querySelectorAll("[data-celebration-unit]").forEach(input => {
    celebrationDraftItems[
      Number(input.dataset.celebrationUnit)
    ].unit = input.value;
  });

  // 取得單價
  document.querySelectorAll("[data-celebration-price]").forEach(input => {
    celebrationDraftItems[
      Number(input.dataset.celebrationPrice)
    ].price = Number(input.value || 0);
  });

  if (!celebrationDraftItems.length) {
    alert("請至少新增一項餐點。");
    return;
  }

  const invalid = celebrationDraftItems.some(item =>
    !item.name ||
    !Number.isFinite(item.price) ||
    item.price <= 0
  );

  if (invalid) {
    alert("請確認每項餐點都有名稱，且價格必須大於 0。");
    return;
  }

  try {
    const items = celebrationDraftItems.map(item => ({
  id: item.id || crypto.randomUUID(),
  name: item.name,
  category: item.category || "單品",
  unit: item.unit === "顆" ? "顆" : "份",
  price: Number(item.price)
}));

 const currentEvent = celebrationEvents.find(
  event => event.id === eventId
);

const categories = [
  ...new Set([
    ...(Array.isArray(currentEvent?.categories)
      ? currentEvent.categories
      : (currentEvent?.items || []).map(
          item => item.category || "單品"
        )),
    ...items.map(item => item.category || "單品")
  ])
].filter(Boolean);
await updateDoc(doc(db, "celebrationEvents", eventId), {
  items,
  categories,
  updatedAt: serverTimestamp()
});

    celebrationDraftItems = items;

    $("celebrationMenuMessage").textContent =
      "慶功宴菜單儲存成功！";

    $("celebrationMenuMessage").classList.remove("hidden");

    alert("慶功宴菜單儲存成功！");

  } catch (error) {
    console.error("儲存慶功宴菜單失敗：", error);
    alert("儲存失敗：" + error.message);
  }

});
function renderItemEditor(){
  $("menuEditor").innerHTML = draftItems.map((it, i) => `
    <div class="editor-row">
     <div>
  <label>餐點名稱</label>
  <input
    data-celebration-name="${i}"
    value="${safe(it.name)}"
    placeholder="例如：便當、水餃"
  >
</div>
      <div>
        <label>計價方式</label>
        <select data-item-unit="${i}">
          <option value="份" ${(it.unit || "份") === "份" ? "selected" : ""}>按份計價</option>
          <option value="顆" ${it.unit === "顆" ? "selected" : ""}>按顆計價</option>
        </select>
      </div>

      <div>
        <label>單價（元）</label>
        <input data-item-price="${i}" type="number" min="0" value="${Number(it.price || 0)}">
      </div>

      <button class="button danger" data-item-remove="${i}">刪除</button>
    </div>
  `).join("");

  document.querySelectorAll("[data-item-name]").forEach(el =>
    el.onchange = () => {
      draftItems[Number(el.dataset.itemName)].name = el.value.trim();
    }
  );

  document.querySelectorAll("[data-item-unit]").forEach(el =>
    el.onchange = () => {
      draftItems[Number(el.dataset.itemUnit)].unit = el.value;
    }
  );
document.querySelectorAll("[data-item-category]").forEach(el =>
  el.onchange = () => {
    draftItems[Number(el.dataset.itemCategory)].category = el.value;
  }
);
  document.querySelectorAll("[data-item-price]").forEach(el =>
    el.onchange = () => {
      draftItems[Number(el.dataset.itemPrice)].price = Math.max(0, Number(el.value || 0));
    }
  );

  document.querySelectorAll("[data-item-remove]").forEach(el =>
    el.onclick = () => {
      draftItems.splice(Number(el.dataset.itemRemove), 1);
      renderItemEditor();
    }
  );
}


function parseMenuText(text) {
  const found = [];
  const seen = new Set();

  const lines = String(text || "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  
const priceRegex = /(?:NT\s*\$?|＄|\$)?\s*((?:\d{1,3}(?:,\d{3})+|\d{1,4})(?:\.\d+)?)\s*元?\s*$/i;
  const cleanLine = line =>
    line
      .replace(/[•●▪■◆◇]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  for (let i = 0; i < lines.length; i++) {
    const line = cleanLine(lines[i]);
    const priceMatch = line.match(priceRegex);

    if (!priceMatch) continue;

    const price = Number(priceMatch[1]);
    if (price < 1 || price > 9999) continue;

    let name = line
      .slice(0, priceMatch.index)
      .replace(/[\s:：$＄\-–—]+$/g, "")
      .trim();

    if (!name && i > 0) {
      const previous = cleanLine(lines[i - 1]);

      if (!priceRegex.test(previous)) {
        name = previous;
      }
    }

    if (!name || /^\d+$/.test(name)) continue;

    const key = `${name}\u0000${price}`;
    if (seen.has(key)) continue;

    seen.add(key);
    found.push({
      id: crypto.randomUUID(),
      name,
      price
    });
  }

  return found;
}

function updateSubmitOrderButton() {
  const button = $("submitOrder");
  if (!button) return;

  const event = selectedEvent();
  const memberId = $("familyMember").value;

  if (!event || !memberId) {
    button.textContent = "送出訂單";
    return;
  }

  const id = `${event.id}_${memberId}`;
  const existing = orders.find(order => order.id === id);

  button.textContent = existing ? "更新訂單" : "送出訂單";
}


async function submitOrder(){
  console.log("測試：submitOrder 已執行");
  const e = selectedEvent();
  const memberId = $("familyMember").value;
  const m = activeMembers().find(x => x.id === memberId);

  if(!e || !m) return alert("請選擇場次與團員。");
  if(!isOpen(e)) return alert("此場次已截止或關閉。");

  const chosen = [];

  for(const el of document.querySelectorAll("[data-qty]")){
    const it = e.items.find(x => x.id === el.dataset.qty);
    if(!it) continue;

    const unit = it.unit === "顆" ? "顆" : "份";
    const qty = Number(el.value || 0);

    if(!Number.isInteger(qty) || qty < 0){
      return alert(`${it.name}的${unit}數量必須是非負整數。`);
    }

    chosen.push({
      itemId: it.id,
      name: it.name,
      price: Number(it.price || 0),
      qty,
      unit
    });
  }

  if(!chosen.some(i => i.qty > 0)){
    return alert("請至少選擇一份餐點或輸入水餃顆數。");
  }

  if(!auth.currentUser) await signInAnonymously(auth);
console.log("目前登入 UID：", auth.currentUser?.uid);
console.log("目前團員 ID：", m.id);
console.log("目前場次 ID：", e.id);
console.log("訂單 ID：", `${e.id}_${m.id}`);
  const id = `${e.id}_${m.id}`;
  const existing = orders.find(o => o.id === id);

const payload = {
  eventId: e.id,
  eventName: e.name,
  eventDate: e.date,
  memberId: m.id,
  memberName: m.name,
  items: chosen,
  note: $("familyNote").value.trim(),
  ownerUid: existing?.ownerUid || auth.currentUser.uid,
  updatedAt: serverTimestamp()
};
  try{
    
    if(existing){
      await updateDoc(doc(db, "lunchOrders", id), payload);
    }else{
      await setDoc(doc(db, "lunchOrders", id), {
        ...payload,
        createdAt: serverTimestamp()
      });
    }

    sayFamily("訂單已儲存！請確認餐點與備註正確。", "ok");
  }catch(e){
    sayFamily("儲存失敗：" + e.message, "error");
  }
}

function resetEventForm(){["editingEventId","eventName","eventDate","eventDeadline","restaurantName","menuText"].forEach(id=>$(id).value="");$("eventDate").value=new Date().toLocaleDateString("en-CA");draftItems=[];renderItemEditor();$("saveEventButton").textContent="儲存場次與菜單";}
// 家長送出或更新訂單
$("submitOrder").addEventListener("click", async () => {
  console.log("送出訂單按鈕已觸發");

  try {
    await submitOrder();
  } catch (error) {
    console.error("訂單送出發生錯誤：", error);
    sayFamily("送出失敗：" + error.message, "error");
  }
});
$("familyMember").addEventListener("change", () => {
  console.log("團員選單變更：", $("familyMember").value);
  renderFamilyForm();
});
async function saveEvent(){
  const name = $("eventName").value.trim();
  const date = $("eventDate").value;
  const deadlineText = $("eventDeadline").value;
  const restaurant = $("restaurantName").value.trim();

  if(!name || !date) {
    return alert("請填寫場次名稱與日期。");
  }

  const items = draftItems.map(i => ({
    id: i.id || crypto.randomUUID(),
    name: String(i.name || "").trim(),
    price: Math.max(0, Number(i.price || 0)),
    unit: i.unit === "顆" ? "顆" : "份",
    flavors: Array.isArray(i.flavors)
      ? i.flavors.map(s => String(s).trim()).filter(Boolean)
      : []
  })).filter(i => i.name);

  if(!items.length) {
    return alert("請至少新增一個餐點。");
  }

  const deadline = deadlineText ? new Date(deadlineText) : "";

  const payload = {
    name,
    date,
    deadline,
    restaurant,
    items,
    status: "open",
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.uid
  };

  try {
    const id = $("editingEventId").value;

    if(id){
      await updateDoc(doc(db, "lunchEvents", id), payload);
      alert("場次已更新。");
    } else {
      await addDoc(collection(db, "lunchEvents"), {
        ...payload,
        createdAt: serverTimestamp(),
        createdBy: currentUser.uid
      });
      alert("場次已建立。");
    }

    resetEventForm();
  } catch(e) {
    alert("儲存失敗：" + e.message);
  }
}

async function deleteSelectedEvent() {
  if (!admin || !currentUser || currentUser.isAnonymous) {
    alert("請先使用已授權的管理者帳號登入。");
    return;
  }

  const eventId = $("adminEvent").value;

  if (!eventId) {
    alert("請先選擇要刪除的場次。");
    return;
  }

  const event = events.find(item => item.id === eventId);

  if (!event) {
    alert("找不到這個場次，請重新整理頁面後再試。");
    return;
  }

  if (!confirm(
    `確定要刪除這個場次嗎？\n\n` +
    `場次：${event.name}\n日期：${event.date}\n\n` +
    "已有訂單的場次將無法刪除。"
  )) {
    return;
  }

  const button = $("deleteEventButton");
  button.disabled = true;

  try {
    // 確認這個場次目前沒有任何訂單
    const orderQuery = query(
      collection(db, "lunchOrders"),
      where("eventId", "==", eventId)
    );

    const orderSnapshot = await getDocs(orderQuery);

    if (!orderSnapshot.empty) {
      alert(
        `這個場次已有 ${orderSnapshot.size} 筆訂單，不能刪除。\n\n` +
        "如不再接受訂餐，請使用「關閉訂餐」功能。"
      );
      return;
    }

    // 再確認場次仍存在
    const eventRef = doc(db, "lunchEvents", eventId);
    const eventSnapshot = await getDoc(eventRef);

    if (!eventSnapshot.exists()) {
      alert("這個場次已不存在，請重新整理頁面。");
      return;
    }

    // 刪除前再次確認沒有訂單
    const finalCheck = await getDocs(
      query(
        collection(db, "lunchOrders"),
        where("eventId", "==", eventId)
      )
    );

    if (!finalCheck.empty) {
      alert("檢查期間出現新訂單，本次取消刪除。");
      return;
    }

    await deleteDoc(eventRef);

    if ($("editingEventId").value === eventId) {
      resetEventForm();
    }

    alert("場次已刪除。");
  } catch (error) {
    alert("刪除失敗：" + error.message);
  } finally {
    button.disabled = false;
  }
}

async function clearStudentMembers() {
  if (!admin || !currentUser || currentUser.isAnonymous) {
    alert("請先使用已授權的管理者帳號登入。");
    return;
  }

  try {
    const snapshot = await getDocs(collection(db, "lunchMembers"));

    const students = snapshot.docs.filter((memberDoc) => {
      const member = memberDoc.data();
      const name = String(member.name || "").trim();

      // 有老師身分或姓名包含「老師」者，一律保留
      return member.role !== "teacher" && !name.includes("老師");
    });

    if (students.length === 0) {
      alert("沒有找到需要清除的學生團員。");
      return;
    }

    const names = students
      .map((memberDoc) => memberDoc.data().name || "未命名")
      .join("、");

    const confirmed = confirm(
      `找到 ${students.length} 位可能的學生團員：\n\n` +
      `${names}\n\n` +
      "請確認以上名單全部都是學生。\n" +
      "老師名單、歷史訂單及場次不會刪除。\n\n" +
      "確定要繼續嗎？"
    );

    if (!confirmed) return;

    const batch = writeBatch(db);

    students.forEach((memberDoc) => {
      batch.delete(doc(db, "lunchMembers", memberDoc.id));
    });

    await batch.commit();

    alert(`已清除 ${students.length} 位學生團員。`);
  } catch (error) {
    console.error("清除學生團員失敗：", error);
    alert("清除失敗：" + error.message);
  }
}

async function loadEventForEdit(){const e=selectedAdminEvent();if(!e)return alert("請先選擇場次。");$("editingEventId").value=e.id;$("eventName").value=e.name||"";$("eventDate").value=e.date||"";$("eventDeadline").value=e.deadline?.toDate?new Date(e.deadline.toDate().getTime()-e.deadline.toDate().getTimezoneOffset()*60000).toISOString().slice(0,16):e.deadline?new Date(e.deadline).toISOString().slice(0,16):"";$("restaurantName").value=e.restaurant||"";draftItems=(e.items||[]).map(i=>({...i}));$("menuText").value=draftItems.map(i=>`${i.name} ${i.price}`).join("\n");renderItemEditor();$("saveEventButton").textContent="儲存場次與菜單";window.scrollTo({top:$("adminView").offsetTop,behavior:"smooth"});}


async function addMember(name) {
  name = name.trim();

  if (!name) return false;

    const normalizedName = name.replace(/\s+/g, "");

  if (
    members.some(
      m => String(m.name || "").replace(/\s+/g, "") === normalizedName
    )
  ) {
    alert(`「${name}」已經存在，請勿重複新增。`);
    return false;
  }

  await addDoc(collection(db, "lunchMembers"), {
    name,
    active: true,
    createdAt: serverTimestamp(),
    createdBy: currentUser.uid
  });

  return true;
}

async function exportExcel(){const e=selectedAdminEvent();if(!e)return alert("請選擇場次。");const XLSX=await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");const rows=orders.filter(o=>o.eventId===e.id);const detail=[["日期",e.date],["場次",e.name],["餐廳",e.restaurant||""],[],["團員姓名","餐點","單價","份數","小計","備註"]];for(const o of rows)for(const i of o.items||[])if(i.qty>0)detail.push([o.memberName,i.name,i.price,i.qty,i.price*i.qty,o.note||""]);const totals={};for(const o of rows)for(const i of o.items||[])if(i.qty>0){if(!totals[i.name])totals[i.name]={price:i.price,qty:0};totals[i.name].qty+=Number(i.qty);}const summary=[["餐點","單價","總份數","小計"],...Object.entries(totals).map(([n,v])=>[n,v.price,v.qty,v.price*v.qty])];const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(detail),"訂單明細");XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(summary),"餐點統計");XLSX.writeFile(wb,`弦樂團訂餐_${e.date||"日期"}.xlsx`);}
async function closeEvent(){const e=selectedAdminEvent();if(!e)return;if(!confirm(`確定關閉「${e.name}」的訂餐嗎？家長將無法再提交或更新。`))return;try{await updateDoc(doc(db,"lunchEvents",e.id),{status:"closed",closedAt:serverTimestamp(),closedBy:currentUser.uid});alert("已關閉訂餐。");}catch(err){alert("關閉失敗："+err.message);}}
function switchView(id){
  document.querySelectorAll(".tab").forEach(b=>
    b.classList.toggle("active",b.dataset.view===id)
  );

  document.querySelectorAll(".view").forEach(v=>
    v.classList.toggle("hidden",v.id!==id)
  );
}

document.querySelectorAll(".tab").forEach(b=>{
  b.addEventListener("click",async()=>{
    const id = b.dataset.view;

    if(id === "adminView" && !admin){
      try{
      const result = await signInWithPopup(
  auth,
  new GoogleAuthProvider()
);

// 暫時顯示 Google 帳號 UID
alert("你的 Google UID：\n" + result.user.uid);
        if(ADMIN_UIDS.includes(result.user.uid)){
          switchView("adminView");
        }else{
          alert("此 Google 帳號尚未取得管理者權限。");
          await signInAnonymously(auth);
          switchView("familyView");
        }
      }catch(e){
        alert("Google 登入失敗：" + e.message);
      }
      return;
    }

    switchView(id);
  });
});
// ================================
// 慶功宴：建立場次
// ================================


$("saveCelebrationEventButton").addEventListener("click", async () => {

  if (!admin) {
    alert("只有管理者可以建立或修改慶功宴。");
    return;
  }

  const name = $("celebrationName").value.trim();
  const date = $("celebrationDate").value;
  const location = $("celebrationLocation").value.trim();
  const deadline = $("celebrationDeadline").value;

  // 取得目前是否正在修改場次
  const editingId = $("celebrationEventId").value.trim();

  if (!name || !date || !location || !deadline) {
    alert("請完整填寫慶功宴名稱、日期、地點及報名截止時間。");
    return;
  }

  if (new Date(deadline) <= new Date()) {
    alert("報名截止時間必須晚於現在。");
    return;
  }

  try {

    if (editingId) {

      // 修改原有場次，不建立新資料
      await updateDoc(doc(db, "celebrationEvents", editingId), {
        name,
        date,
        location,
        deadline: new Date(deadline),
        updatedAt: serverTimestamp()
      });

      alert("慶功宴場次修改成功！");

    } else {

      // 新增場次才產生新的 ID
      const id = crypto.randomUUID();

      await setDoc(doc(db, "celebrationEvents", id), {
        name,
        date,
        location,
        deadline: new Date(deadline),
        status: "open",
        categories: [],
        items: [],
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      alert("慶功宴建立成功！");
    }

    // 清除修改狀態
    $("celebrationEventId").value = "";
    $("saveCelebrationEventButton").textContent = "建立慶功宴";

    $("celebrationAdminMessage").textContent =
      "場次資料已成功儲存！";

    $("celebrationAdminMessage").classList.remove("hidden");

  } catch (e) {
    console.error("儲存慶功宴場次失敗：", e);
    alert("儲存失敗：" + e.message);
  }

});

$("deleteSelectedOrdersButton").addEventListener(
  "click",
  deleteSelectedOrders
);
$("newItemButton").addEventListener("click",()=>{draftItems.push({id:crypto.randomUUID(),name:"",price:0});renderItemEditor();});
$("parseTextButton").addEventListener("click",()=>{const found=parseMenuText($("menuText").value);if(!found.length)return alert("未解析到餐點。請使用「餐點名稱 價格」格式，或手動新增。");draftItems=found;renderItemEditor();alert(`解析到 ${found.length} 個餐點，請逐項校正。`);});

// 菜單圖片預覽
$("menuImageFile").addEventListener("change", () => {
  const file = $("menuImageFile").files[0];

  if (!file) return;

  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/webp"
  ];

  if (!allowedTypes.includes(file.type)) {
    alert("目前只支援 JPG、PNG、WEBP 圖片。");
    $("menuImageFile").value = "";
    $("menuImagePreview").classList.add("hidden");
    return;
  }

  if (file.size > 7 * 1024 * 1024) {
    alert("圖片太大，請選擇 7MB 以下的圖片。");
    $("menuImageFile").value = "";
    $("menuImagePreview").classList.add("hidden");
    return;
  }

  const reader = new FileReader();

  reader.onload = () => {
    $("menuImagePreviewImg").src = reader.result;
    $("menuImagePreview").classList.remove("hidden");
  };

  reader.readAsDataURL(file);
});

// AI 菜單辨識結果暫存
let recognizedMenuItems = [];

// 顯示 AI 辨識結果
function showRecognizedMenu(result) {
  recognizedMenuItems = Array.isArray(result.items)
    ? result.items
    : [];

  if (!recognizedMenuItems.length) {
    $("menuRecognitionStatus").textContent =
      "沒有辨識到餐點，請確認圖片是否清晰。";
    return;
  }

  $("menuRecognitionList").innerHTML =
    recognizedMenuItems.map(item => `
      <div class="editor-row">
        <div>
          <strong>${safe(item.name || "未辨識名稱")}</strong>
          <div class="fineprint">
            分類：${safe(item.category || "未分類")}
          </div>
          ${
            item.uncertain
              ? '<div class="fineprint" style="color:#d97706;">⚠️ 此項辨識不確定，請人工確認</div>'
              : ""
          }
        </div>
        <div>
          <strong>價格：${
            Number.isFinite(Number(item.price))
              ? Number(item.price)
              : "未辨識"
          }</strong>
        </div>
      </div>
    `).join("");

  $("menuRecognitionResults").classList.remove("hidden");

  $("menuRecognitionStatus").textContent =
    `成功辨識 ${recognizedMenuItems.length} 個餐點，請檢查名稱及價格。`;
}


// 點擊 AI 辨識菜單
$("recognizeMenuButton").addEventListener("click", async () => {
  const button = $("recognizeMenuButton");

  try {
    if (!currentUser || currentUser.isAnonymous || !admin) {
      alert("只有管理員可以使用 AI 菜單辨識。");
      return;
    }

    const file = $("menuImageFile").files[0];

    if (!file) {
      alert("請先選擇菜單圖片。");
      return;
    }

    const bridge = $("menuAiBridge");

    if (!bridge) {
      alert("AI 辨識服務尚未載入，請重新整理網頁。");
      return;
    }

    button.disabled = true;
    $("menuRecognitionStatus").textContent =
      "正在準備圖片，請稍候……";
    $("menuRecognitionResults").classList.add("hidden");

    recognizedMenuItems = [];

    // 取得 Firebase 登入憑證
    const idToken = await currentUser.getIdToken();

    // 將圖片轉換成 Base64
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("圖片讀取失敗"));

      reader.readAsDataURL(file);
    });

    const base64Image = dataUrl.split(",")[1];

    const requestId =
      Date.now().toString() + "-" +
      Math.random().toString(36).slice(2);

    $("menuRecognitionStatus").textContent =
      "圖片已準備完成，正在送出 AI 辨識……";

    // 建立表單，透過 POST 傳送至 Apps Script
    const form = document.createElement("form");

    form.method = "POST";
    form.action =
  "https://script.google.com/macros/s/AKfycbxyd3D9X_B25IXQILQ4sRFJXu34mApwwPLf2uM6TlluLGvadu6b3nBCRlTdteq6gsK9gQ/exec";
    form.target = "menuAiBridge";
    form.style.display = "none";

    const fields = {
      idToken: idToken,
      image: base64Image,
      mimeType: file.type,
      requestId: requestId
    };

    Object.entries(fields).forEach(([name, value]) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    });

    document.body.appendChild(form);
    form.submit();
    form.remove();

    $("menuRecognitionStatus").textContent =
      "AI 正在辨識菜單，請稍候……";

    // 每 2 秒查詢一次 Firestore，最多等待 3 分鐘
    let completed = false;

    for (let i = 0; i < 450; i++) {
      await new Promise(resolve => setTimeout(resolve, 2000));

      const jobRef = doc(db, "menuAiJobs", requestId);
      const jobSnapshot = await getDoc(jobRef);

      if (!jobSnapshot.exists()) {
        continue;
      }

      const job = jobSnapshot.data();

      // 確認結果屬於目前登入的管理員
      if (job.ownerUid !== currentUser.uid) {
        throw new Error("辨識結果帳號不符，無法讀取。");
      }

      if (job.status === "error") {
        throw new Error(job.message || "AI 菜單辨識失敗。");
      }

      if (job.status === "done") {
        showRecognizedMenu({
          items: job.items || []
        });

        completed = true;
        break;
      }
    }

    if (!completed) {
      throw new Error("等待辨識結果逾時，請稍後重新嘗試。");
    }

  } catch (error) {
    $("menuRecognitionStatus").textContent =
      "辨識發生錯誤：" + error.message;

  } finally {
    button.disabled = false;
  }
});


// 確認匯入 AI 辨識結果
$("applyRecognizedMenuButton").addEventListener("click", () => {
  if (!recognizedMenuItems.length) {
    alert("目前沒有可匯入的辨識結果。");
    return;
  }

  const validItems = recognizedMenuItems
    .filter(item => item.name && String(item.name).trim())
    .map(item => ({
      name: String(item.name).trim(),
      unit: "份",
      price: Math.max(0, Number(item.price) || 0)
    }));

  if (!validItems.length) {
    alert("沒有有效的餐點名稱，請重新辨識。");
    return;
  }

  // 匯入原有餐點編輯器
  draftItems = validItems;

  renderItemEditor();

  $("menuRecognitionStatus").textContent =
    `已匯入 ${validItems.length} 個餐點，請檢查並修改後再儲存。`;

  $("menuRecognitionResults").classList.add("hidden");

  alert(
    `已匯入 ${validItems.length} 個餐點！\n請確認名稱與價格，再使用原本的儲存功能。`
  );
});

$("saveEventButton").addEventListener("click",saveEvent);$("resetEventButton").addEventListener("click",resetEventForm);$("loadEditButton").addEventListener("click",loadEventForEdit);
// 家長切換訂餐場次
$("familyEvent").addEventListener("change", () => {
  renderFamilyForm();
});
$("adminEvent").addEventListener("change", () => {
  const e = selectedAdminEvent();

  // 切換場次時，載入該場次原有菜單
  draftItems = (e?.items || []).map(i => ({ ...i }));

  // 更新菜單編輯畫面
  renderItemEditor();

  // 更新訂單統計
  renderSummary();
});$("printButton").addEventListener("click",()=>window.print());$("excelButton").addEventListener("click",exportExcel);$("closeEventButton").addEventListener("click",closeEvent);
// 慶功宴：列印學生／老師報表
$("printCelebrationMemberButton").addEventListener("click", () => {
  if (!$("celebrationReportEvent").value) {
    alert("請先選擇慶功宴場次。");
    return;
  }

  document.body.classList.remove("print-celebration-parent");
document.body.classList.add("print-celebration-member");

// 先記錄原本展開／收合狀態
saveCelebrationDetailsState();

// 再展開報表供列印
document
  .querySelectorAll(".celebration-report-details")
  .forEach(details => {
    details.open = true;
  });

window.print();
});


// 慶功宴：列印家長報表
$("printCelebrationParentButton").addEventListener("click", () => {
  if (!$("celebrationReportEvent").value) {
    alert("請先選擇慶功宴場次。");
    return;
  }

document.body.classList.remove("print-celebration-member");
document.body.classList.add("print-celebration-parent");

// 先記錄原本展開／收合狀態
saveCelebrationDetailsState();

// 再展開報表供列印
document
  .querySelectorAll(".celebration-report-details")
  .forEach(details => {
    details.open = true;
  });

window.print();
});
// 慶功宴：記錄列印前所有區塊的展開／收合狀態
let celebrationDetailsOpenState = [];

function saveCelebrationDetailsState() {
  celebrationDetailsOpenState = [
    ...document.querySelectorAll("details")
  ].map(details => ({
    element: details,
    open: details.open
  }));
}

// 慶功宴：列印結束後恢復原狀
window.addEventListener("afterprint", () => {
  celebrationDetailsOpenState.forEach(item => {
    item.element.open = item.open;
  });

  celebrationDetailsOpenState = [];

  document.body.classList.remove(
    "print-celebration-member",
    "print-celebration-parent"
  );
});

$("deleteEventButton").addEventListener(
  "click",
  deleteSelectedEvent
);
$("clearStudentMembersButton").addEventListener(
  "click",
  clearStudentMembers
);

$("bulkImportButton").addEventListener("click", async () => {
  const names = $("bulkMembers").value
    .split(/[\r\n,，、；;]+/)
    .map(name => name.trim())
    .filter(Boolean);

  const uniqueNames = [...new Set(names)];

  if (uniqueNames.length === 0) {
    alert("請先輸入團員姓名。");
    return;
  }

  const button = $("bulkImportButton");
  button.disabled = true;

  let added = 0;
  let skipped = 0;
  const failed = [];

  try {
    for (const name of uniqueNames) {
      button.textContent = `匯入中：${name}`;

      try {
        const result = await Promise.race([
          addMember(name),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error("等待新增資料逾時，請檢查 Firebase 連線")),
              15000
            )
          )
        ]);

        if (result) {
          added++;
        } else {
          skipped++;
        }
      } catch (e) {
        failed.push(`${name}：${e.message}`);
        console.error("團員新增失敗：", name, e);
      }
    }

    alert(
      `批次匯入完成！\n` +
      `成功新增：${added} 位\n` +
      `重複姓名：${skipped} 位\n` +
      `新增失敗：${failed.length} 位` +
      (failed.length ? `\n\n${failed.join("\n")}` : "")
    );

    if (added > 0) {
      $("bulkMembers").value = "";
    }

  } finally {
    button.disabled = false;
    button.textContent = "匯入名單";
  }
});

onAuthStateChanged(auth,async user=>{
  currentUser=user;

  admin=!!user &&
    !user.isAnonymous &&
    ADMIN_UIDS.includes(user.uid) &&
    !ADMIN_UIDS.some(x=>x.startsWith("請替換"));

  $("adminTab").classList.remove("hidden");
  $("adminTools").classList.toggle("hidden",!admin);

  $("adminBadge").textContent = admin
    ? "管理者已授權"
    : user && !user.isAnonymous
      ? "尚未授權"
      : "尚未登入";

  if(user && !user.isAnonymous && !admin){
    $("uidNotice").classList.remove("hidden");
    $("uidNotice").textContent =
      `目前 Google 帳號 UID：${user.uid}。此帳號尚未取得管理者權限。`;
  }else{
    $("uidNotice").classList.add("hidden");
  }

  if(!user){
    try{
      await signInAnonymously(auth);
    }catch(e){
      say("匿名登入失敗："+e.message,"error");
    }
  }

  if(user){
    startListeners();
    say(
      admin
        ? "已連線，管理者權限已啟用。"
        : "已連線。家長可使用共用連結填單。",
      "ok"
    );

    if(!admin && document.querySelector(".tab.active")?.dataset.view === "adminView"){
      switchView("familyView");
    }
  }
});

$("eventDate").value=new Date().toLocaleDateString("en-CA");
