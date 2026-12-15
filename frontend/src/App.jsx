import CompleteRegistration from "./pages/CompleteRegistration";
import AppRoutes from "./routes/AppRoutes";

function App() {
  return window.location.pathname === "/register/complete" ? <CompleteRegistration /> : <AppRoutes />;
}

export default App;