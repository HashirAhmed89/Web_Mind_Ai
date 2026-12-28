const questions = [
  "What is this website about?",
  "Summarize this website.",
  "What are the important details?",
  "What products or services are available?",
];

export default function SuggestedQuestions({ onSelect }) {
  return (
    <div className="suggested-questions">
      <p>Try asking</p>
      <div className="suggested-question-list">
        {questions.map((question) => (
          <button
            key={question}
            onClick={() => onSelect(question)}
            type="button"
          >
            {question}
            <span aria-hidden="true">→</span>
          </button>
        ))}
      </div>
    </div>
  );
}
