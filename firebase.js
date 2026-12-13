// Import the functions you need from the SDKs you need
import { initializeApp } from "firebase/app";
import { getAnalytics } from "firebase/analytics";
// TODO: Add SDKs for Firebase products that you want to use
// https://firebase.google.com/docs/web/setup#available-libraries

// Your web app's Firebase configuration
// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyBOECOGDa9gtbsk2NpRr8R-rcDn5UQ46H4",
  authDomain: "whalepay-287d7.firebaseapp.com",
  projectId: "whalepay-287d7",
  storageBucket: "whalepay-287d7.firebasestorage.app",
  messagingSenderId: "1009112363169",
  appId: "1:1009112363169:web:4010c12c890d9e9e6300e0",
  measurementId: "G-2542CN8TKT"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);