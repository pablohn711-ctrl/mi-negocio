/* Conecta la app con Firebase: inicio de sesión con Google + Firestore.
   Si falta la configuración o no carga Firebase, la app sigue funcionando en local. */
import { firebaseConfig as cfg } from './firebase-config.js';
import { createSync } from './sync-core.js';

const SY = window.SY, APP = window.APP;
const V = '10.14.1', B = 'https://www.gstatic.com/firebasejs/' + V + '/';
const configured = !!(cfg && cfg.apiKey && cfg.projectId && !/PEGA/i.test(cfg.apiKey + cfg.projectId));
SY.cfg = configured;

function label() {
  if (!SY.user) return '';
  if (SY.status === 'connecting') return 'Conectando…';
  if (!navigator.onLine) return 'Sin conexión: los cambios se subirán al reconectar';
  if (SY.pending) return 'Subiendo cambios…';
  return '✓ Sincronizado';
}
SY.label = label;
const setStatus = (s, extra) => { SY.status = s; if (extra) Object.assign(SY, extra); APP.refresh(); };
const ready = () => { SY.ready = true; };
window.addEventListener('online', () => APP.refresh());
window.addEventListener('offline', () => APP.refresh());

if (!configured) {
  ready(); setStatus('local');
} else {
  (async () => {
    let A, Au, Fs;
    try {
      [A, Au, Fs] = await Promise.all([import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'), import(B + 'firebase-firestore.js')]);
    } catch (e) {
      ready(); setStatus('noload');
      return;
    }
    const app = A.initializeApp(cfg);
    const auth = Au.getAuth(app);
    let db;
    try {
      db = Fs.initializeFirestore(app, { localCache: Fs.persistentLocalCache({ tabManager: Fs.persistentMultipleTabManager() }) });
    } catch (e) { db = Fs.getFirestore(app); }
    let sync = null, uid = null, wid = null, unTeam = null;
    const lget = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
    const lset = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

    const backend = {
      set: (c, id, data) => Fs.setDoc(Fs.doc(db, 'usuarios', wid, c, id), data),
      listen: (c, cb, onErr) => Fs.onSnapshot(Fs.collection(db, 'usuarios', wid, c), snap => {
        cb(snap.docChanges().map(x => ({ id: x.doc.id, type: x.type, data: x.type === 'removed' ? null : x.doc.data() })),
          { fromCache: snap.metadata.fromCache, offline: !navigator.onLine, pending: snap.metadata.hasPendingWrites });
      }, onErr)
    };

    const stop = () => { if (sync) { sync.stop(); sync = null; } APP.onSave = null; };
    const stopTeam = () => { if (unTeam) { try { unTeam(); } catch (e) {} unTeam = null; } };

    /* ---- Equipo: invitaciones (colección equipos, id = dueño__correo) ---- */
    const teamOf = d => ({ id: d.id, owner: d.owner, ownerEmail: d.ownerEmail || '', rol: d.rol === 'op' ? 'op' : 'ver', ventas: !!d.ventas, cots: d.rol === 'op' || !!d.ventas, ctos: !!d.ctos, prods: !!d.prods });
    const colsOf = t => !t ? undefined : ['ped'].concat(t.ventas ? ['tx', 'est', 'biz'] : t.rol === 'op' ? ['est', 'biz'] : [], t.ctos ? ['cts'] : [], t.prods ? ['prods'] : []);
    function startSync() {
      stop();
      const t = SY.team;
      wid = t ? t.owner : uid;
      let last = null;
      try { last = localStorage.getItem('negocio_uid'); } catch (e) {}
      if (last && last !== wid) APP.reset();            // otro negocio/cuenta en este aparato: empezar limpio
      try { localStorage.setItem('negocio_uid', wid); } catch (e) {}
      setStatus('connecting');
      sync = createSync({
        getState: APP.getS,
        backend,
        cols: colsOf(t),
        readOnly: !!t && t.rol === 'ver',
        onChange: () => { APP.persist(); APP.refresh(); },
        onStatus: st => { SY.pending = !!st.pending; setStatus(st.ready ? 'ok' : 'connecting'); },
        onError: e => { SY.err = 'Error de sincronización: ' + (e && (e.code || e.message) || e); APP.refresh(); }
      });
      APP.onSave = () => sync && sync.local();
      sync.start();
    }
    function watchInvites(email) {
      stopTeam();
      if (!email) return;
      try {
        unTeam = Fs.onSnapshot(Fs.query(Fs.collection(db, 'equipos'), Fs.where('email', '==', email)), snap => {
          const list = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
          const cur = SY.team;
          if (cur) {
            const mine = list.find(x => x.id === cur.id);
            if (!mine) { if (!snap.metadata.fromCache) { lset('negocio_team', null); SY.team = null; SY.invites = []; startSync(); APP.toast('Tu acceso al equipo terminó'); } }
            else { const n = teamOf(mine); if (JSON.stringify(n) !== JSON.stringify(cur)) { SY.team = n; lset('negocio_team', Object.assign({ uid }, n)); startSync(); } }
          }
          const no = lget('negocio_team_no', []);
          SY.invites = list.filter(x => (!cur || x.id !== cur.id) && !no.includes(x.id)).map(teamOf);
          APP.refresh(); if (SY.invites.length && APP.invite) APP.invite();
        }, () => {});
      } catch (e) {}
    }
    SY.teamJoin = id => {
      const inv = (SY.invites || []).find(x => x.id === id); if (!inv) return;
      SY.team = inv; SY.invites = []; lset('negocio_team', Object.assign({ uid }, inv)); startSync();
    };
    SY.teamDecline = id => { const no = lget('negocio_team_no', []); if (!no.includes(id)) no.push(id); lset('negocio_team_no', no); SY.invites = (SY.invites || []).filter(x => x.id !== id); APP.refresh(); };
    SY.teamLeave = () => { lset('negocio_team', null); const id = SY.team && SY.team.id; if (id) SY.teamDecline(id); SY.team = null; startSync(); };
    // Solo el dueño
    const me = () => (SY.user && SY.user.email || '').toLowerCase();
    SY.teamList = async () => {
      const s = await Fs.getDocs(Fs.query(Fs.collection(db, 'equipos'), Fs.where('owner', '==', uid)));
      return s.docs.map(d => Object.assign({ id: d.id }, d.data())).sort((a, b) => a.email < b.email ? -1 : 1);
    };
    SY.teamSave = (email, d) => {
      email = String(email || '').trim().toLowerCase();
      return Fs.setDoc(Fs.doc(db, 'equipos', uid + '__' + email), { owner: uid, ownerEmail: me(), email, rol: d.rol === 'op' ? 'op' : 'ver', ventas: !!d.ventas, ctos: !!d.ctos, prods: !!d.prods });
    };
    SY.teamDel = id => Fs.deleteDoc(Fs.doc(db, 'equipos', id));

    SY.login = async () => {
      SY.err = '';
      const provider = new Au.GoogleAuthProvider();
      try {
        await Au.signInWithPopup(auth, provider);
      } catch (e) {
        const code = e && e.code || '';
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
        if (code === 'auth/popup-blocked') { try { await Au.signInWithRedirect(auth, provider); return; } catch (e2) {} }
        SY.err = code === 'auth/unauthorized-domain'
          ? 'Este sitio no está autorizado en Firebase. Agrega "' + location.hostname + '" en Authentication → Configuración → Dominios autorizados.'
          : 'No se pudo iniciar sesión (' + (code || 'error') + ').';
        APP.refresh();
      }
    };
    SY.logout = async () => {
      stop();
      APP.reset();
      stopTeam(); SY.team = null; SY.invites = [];
      try { localStorage.removeItem('negocio_uid'); localStorage.removeItem('negocio_team'); } catch (e) {}
      await Au.signOut(auth);
    };

    Au.onAuthStateChanged(auth, user => {
      stop(); stopTeam();
      ready();
      if (!user) { SY.user = null; SY.team = null; SY.pending = false; setStatus('signedout'); return; }
      uid = user.uid;
      APP.useAccount();                                // sale del modo sin cuenta (si estaba)
      SY.user = { uid, email: user.email || '', name: user.displayName || '' };
      const st = lget('negocio_team', null);
      SY.team = st && st.uid === uid ? teamOf(st) : null;   // equipo guardado de esta misma cuenta
      SY.invites = [];
      startSync();
      watchInvites(SY.user.email);
    });
  })();
}
